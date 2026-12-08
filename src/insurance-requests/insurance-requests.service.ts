import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { CreateInsuranceRequestDto } from './dto/create-insurance-request.dto';
import { UpdateInsuranceRequestDto } from './dto/update-insurance-request.dto';
import { PrismaService } from 'src/prisma/prisma.service';
import { ClaimStatus, Document, InsuranceRequest, Prisma, Role } from '@prisma/client';
import { PaginatedResult } from 'src/common/interfaces/paginated-result.interface';
import { DocumentResponseDto, MutateResponseInsuranceRequestDto } from './dto/mutate-response-insurance-requests.dto';
import { FileService } from 'src/file/file.service';
import { CommonService } from 'src/common/common.service';
import { AddAssigneeInsuranceRequestDto } from './dto/assign-insurance-requests.dto';
import {
  CLAIM_STATUS_LABELS,
  isStatusHiddenFromHospital,
  maskStatusForHospital,
} from 'src/common/constants/claim-status.constants';
import { isAdminRole } from 'src/common/utils/access.utils';

@Injectable()
export class InsuranceRequestsService {

  constructor(
    private prisma: PrismaService,
    private fileService: FileService,
    private readonly commonService: CommonService
  ) { }

  /**
   * The next CLM- number: one past the highest number in use. Not "the newest
   * claim's number + 1": claims loaded from the client's history are dated at
   * their admission, so the newest claim by createdAt need not hold the highest
   * number, and the next claim created would collide with a loaded one.
   */
  private async generateClaimRefNumber(): Promise<string> {
    const [{ max }] = await this.prisma.$queryRaw<{ max: number | null }[]>`
      SELECT MAX(CAST(SUBSTRING("refNumber" FROM 5) AS INTEGER)) AS max
      FROM "InsuranceRequest"
      WHERE "refNumber" ~ '^CLM-[0-9]+$'`;
    return `CLM-${String((max ?? 0) + 1).padStart(5, '0')}`;
  }

  private async addPresignedUrlsToHospital(hospital: { id: string; name: string; rateListFileNames: string[] }) {
    if (!hospital?.rateListFileNames?.length) {
      return { ...hospital, rateListUrls: [] };
    }
    const rateListUrls = await Promise.all(
      hospital.rateListFileNames.map((fileName) =>
        this.fileService.getPresignedUrl(fileName)
      )
    );
    return { ...hospital, rateListUrls };
  }

  async create(
    data: CreateInsuranceRequestDto,
    uploadedBy: string,
    userName: string,
    hospitalScope?: string
  ): Promise<MutateResponseInsuranceRequestDto> {
    const { patientId, assignedTo, documents, ...rest } = data;

    // refused up front, before a claim number is taken or anything written
    if (!documents?.length) throw new BadRequestException('Add at least one document to the claim');

    // notification to superadmin or default larisha admin  along with activity
    const isSuperAdminExists = await this.prisma.user.findFirst({
      where: { role: Role.SUPER_ADMIN },
      select: { id: true }
    })
    if (!isSuperAdminExists) throw new BadRequestException("No SuperAdmin found!")

    const patient = await this.prisma.patient.findFirst({
      where: { id: patientId, ...(hospitalScope && { hospitalUserId: hospitalScope }) }
    });
    if (!patient) throw new BadRequestException('Invalid patient ID');

    const refNumber = await this.generateClaimRefNumber();
    const isSettlement = rest.status === "SETTLED";

    // The claim and its documents are written together: a claim whose documents
    // fail to save must not be left behind (it used to be, with its "created"
    // notifications already sent). Notifications go out only once both exist.
    const { createdClaim, createdDocuments } = await this.prisma.$transaction(async (tx) => {
      const createdClaim = await tx.insuranceRequest.create({
        data: {
          ...rest,
          // ...(assignedTo && { user: { connect: { id: assignedTo } } }),
          patient: { connect: { id: patientId } },
          refNumber,
          ...(isSettlement && {
            settlementDate: new Date(),
            updatedSettlementDate: new Date()
          })
        },
        include: {
          patient: { select: { id: true, name: true, hospital: { select: { id: true } } } }
        }
      });

      const createdDocuments = await tx.document.createManyAndReturn({
        data: documents.map((document) => ({
          ...document,
          uploadedBy,
          insuranceRequestId: createdClaim.id,
          remark: document.remark ? document.remark : undefined
        })),
        select: { id: true, insuranceRequestId: true, fileName: true, type: true }
      })

      if (!createdDocuments.length) throw new BadRequestException("Failed to create documents!")
      return { createdClaim, createdDocuments }
    });

    if (!createdClaim) throw new BadRequestException("Failed to create claim!")
    const patientHospitalId = createdClaim.patient.hospital.id

    // notify to super admin and hospital user
    const notificationPayload = {
      userId: uploadedBy,
      insuranceRequestId: createdClaim.id,
      message: `${userName} created claim ${refNumber}`
    }

    // also written to the claim's chat history
    await this.commonService.notifyClaimEvent({
      ...notificationPayload,
      includeSuperAdmins: true
    })

    if (createdClaim.isPreAuth) {
      await this.commonService.notifyClaimEvent({
        userId: uploadedBy,
        insuranceRequestId: createdClaim.id,
        message: `${userName} marked pre-auth as done for ${refNumber}`,
        includeSuperAdmins: true,
      })
    }


    // notify and create comment for hospital and superadmin
    const notifyAndHistoryPayload = {
      userId: uploadedBy,
      insuranceRequestId: createdClaim.id,
      message: `${userName} uploaded ${createdDocuments.length} document(s) for ${refNumber}`,
    }

    await this.commonService.notifyClaimEvent({
      ...notifyAndHistoryPayload,
      includeSuperAdmins: true
    })

    return {
      id: createdClaim.id,
      refNumber: createdClaim.refNumber,
      doctorName: createdClaim.doctorName,
      tpaName: createdClaim.tpaName,
      insuranceCompany: createdClaim.insuranceCompany,
      documents: createdDocuments
    }
  }

  async findAll(params: {
    skip?: number;
    take?: number;
    where?: Prisma.InsuranceRequestWhereInput;
    orderBy?: Prisma.InsuranceRequestOrderByWithRelationInput;
    /** Caller's role; hospital-level callers never see the invoicing statuses. */
    viewerRole?: Role;
  }): Promise<PaginatedResult<InsuranceRequest>> {
    const { skip, take, where, orderBy, viewerRole } = params;
    const [total, rawData] = await this.prisma.$transaction([
      this.prisma.insuranceRequest.count({ where }),
      this.prisma.insuranceRequest.findMany({
        skip,
        take,
        where,
        orderBy,
        include: {
          patient: {
            select: {
              id: true,
              name: true,
              hospital: { select: { id: true, name: true, rateListFileNames: true } }
            }
          },
          assignee: { select: { id: true, name: true } }
        }
      })
    ]);

    const hideInvoicing = viewerRole !== undefined && !isAdminRole(viewerRole);

    const data = await Promise.all(
      rawData.map(async (raw) => {
        const claim = hideInvoicing
          ? { ...raw, status: maskStatusForHospital(raw.status) }
          : raw;
        if (claim.patient?.hospital) {
          const hospitalWithUrls = await this.addPresignedUrlsToHospital(claim.patient.hospital as any);
          return {
            ...claim,
            patient: { ...claim.patient, hospital: hospitalWithUrls }
          };
        }
        return claim;
      })
    );

    return { total, data: data as InsuranceRequest[] };
  }

  async addPresignedUrls(docs: Document[]) {
    return await Promise.all(
      docs.map(async (doc) => ({
        ...doc,
        url: await this.fileService.getPresignedUrl(doc.fileName)
      }))
    );
  }

  async findOne(
    insuranceRequestWhereUniqueInput: Prisma.InsuranceRequestWhereUniqueInput,
    /** Caller's role. Hospital-level callers get no billing and a masked status. */
    viewerRole?: Role
  ): Promise<InsuranceRequest | null> {
    const isLarisha = viewerRole === undefined || isAdminRole(viewerRole);
    const insuranceRequest = await this.prisma.insuranceRequest.findUniqueOrThrow({
      where: insuranceRequestWhereUniqueInput,
      include: {
        // Larisha's own invoicing: never included for a hospital-level caller
        billing: isLarisha,
        patient: {
          select: {
            id: true,
            name: true,
            hospital: { select: { id: true, name: true, rateListFileNames: true } }
          }
        },
        assignee: { select: { id: true, name: true } },
        documents: true,
        queries: { include: { documents: true } },
        enhancements: { include: { documents: true } }
      },
    });

    // Generate presigned URLs for hospital rate list files
    if (insuranceRequest.patient?.hospital) {
      (insuranceRequest.patient.hospital as any) = await this.addPresignedUrlsToHospital(
        insuranceRequest.patient.hospital as any
      );
    }

    if (insuranceRequest.documents?.length > 0) {
      //keep only main claim documents and remove query,enhancements 
      insuranceRequest.documents = insuranceRequest.documents.filter(
        (doc) => !doc.enhancementId && !doc.queryId
      );
      insuranceRequest.documents = await this.addPresignedUrls(insuranceRequest.documents)
    }

    // Separate enhancement-linked queries from top-level ones
    const enhancementQueryMap = new Map<string, any[]>();

    if (insuranceRequest.queries.length > 0) {
      //keep only main claim queries and remove enhancements  
      insuranceRequest.queries = insuranceRequest.queries.filter((query) => {
        if (query.enhancementId) {
          const arr = enhancementQueryMap.get(query.enhancementId) || [];
          arr.push(query);
          enhancementQueryMap.set(query.enhancementId, arr);
          return false; // remove from top-level
        }
        return true; // keep in top-level
      });

      for (const query of insuranceRequest.queries) {
        if (query.documents.length > 0) {
          query.documents = await this.addPresignedUrls(query.documents)
        }
      }
    }

    if (insuranceRequest.enhancements.length > 0) {
      for (const enhancement of insuranceRequest.enhancements) {
        if (enhancement.documents.length > 0) {
          //filter query from enhancement documents
          enhancement.documents = enhancement.documents.filter(
            (doc) => !doc.queryId
          );
          enhancement.documents = await this.addPresignedUrls(enhancement.documents)
        }

        // Attach enhancement-specific queries
        const queries = enhancementQueryMap.get(enhancement.id) || [];
        for (const query of queries) {
          if (query.documents.length > 0) {
            query.documents = await this.addPresignedUrls(query.documents);
          }
        }

        // Inject the queries under each enhancement
        (enhancement as any).queries = queries;
      }
    }

    if (!isLarisha) insuranceRequest.status = maskStatusForHospital(insuranceRequest.status);

    return insuranceRequest;
  }

  async assignClaim(params: {
    where: Prisma.InsuranceRequestWhereUniqueInput,
    data: AddAssigneeInsuranceRequestDto,
    userId: string,
    userName: string
  }): Promise<Partial<InsuranceRequest>> {
    const { where, data, userId, userName } = params
    const { assignedTo: assigneeId } = data

    const result = await this.prisma.insuranceRequest.update({
      where,
      data: {
        assignee: { connect: { id: assigneeId } }
      },
      select: {
        id: true, refNumber: true, assignedTo: true,
        assignee: { select: { id: true, name: true } },
        patient: { select: { hospitalUserId: true } }
      }
    })
    if (result) {
      // notify to claim hospital and its assignee
      const notificationPayload = {
        userId,
        insuranceRequestId: result.id,
        message: `${userName} has assigned ${result.refNumber} to ${result.assignee.name}.`
      }

      // chat history line; the other side of the claim is notified
      await this.commonService.notifyClaimEvent({
        ...notificationPayload,
        alsoNotify: [assigneeId]
      })
    }
    const { id, refNumber, assignedTo } = result
    return {
      id,
      refNumber,
      assignedTo
    }
  }

  async update(params: {
    where: Prisma.InsuranceRequestWhereUniqueInput,
    data: UpdateInsuranceRequestDto,
    uploadedBy: string,
    userName: string,
    hospitalScope?: string,
    /** omitted means an internal caller, trusted with every status */
    viewerRole?: Role
  }): Promise<MutateResponseInsuranceRequestDto> {

    const { where, data, uploadedBy, userName, hospitalScope, viewerRole } = params;
    const { patientId, assignedTo, documents, isBasicClaimUpdate, ...rest } = data;
    let updatedDocuments: DocumentResponseDto[] = []
    let createdDocuments: DocumentResponseDto[] = []
    let assigneeId: string;

    const claimExists = await this.prisma.insuranceRequest.findUnique({
      where,
      select: { id: true, assignedTo: true, status: true, isPreAuth: true, settlementDate: true }
    })
    if (!claimExists) throw new BadRequestException('Invalid claim ID');

    // Masking a status on the way out is not enough on its own: without this a
    // hospital user could PATCH the claim into INVOICE_RAISED, moving it into
    // Larisha's invoicing stage, and then be shown "Settled" for it.
    if (
      rest.status !== undefined &&
      viewerRole !== undefined &&
      !isAdminRole(viewerRole) &&
      isStatusHiddenFromHospital(rest.status)
    ) {
      throw new ForbiddenException(`Not allowed to set status ${rest.status}`);
    }

    // The settlement popup always sends status SETTLED. On a claim already in
    // Larisha's invoicing that is a re-save of the settlement details, not a
    // move back: without this, a hospital editing what it is shown as a settled
    // claim would silently pull it out of Larisha's invoicing.
    if (rest.status === ClaimStatus.SETTLED && isStatusHiddenFromHospital(claimExists.status)) {
      delete rest.status;
    }

    // An invoice is raised for an amount: the web app asks for it in a popup and
    // saves it to the billing record before moving the status, and this keeps
    // any other caller from raising one without it.
    if (rest.status === ClaimStatus.INVOICE_RAISED && claimExists.status !== ClaimStatus.INVOICE_RAISED) {
      const billing = await this.prisma.claimBilling.findUnique({
        where: { insuranceRequestId: claimExists.id },
        select: { invoiceAmount: true },
      });
      if (billing?.invoiceAmount == null) {
        throw new BadRequestException('Enter the invoice amount before raising the invoice');
      }
    }

    if (isBasicClaimUpdate) {
      // if it is from basic claim edit without assignee
      const isSuperAdminExists = await this.prisma.user.findFirst({
        where: { role: Role.SUPER_ADMIN },
        select: { id: true }
      })
      if (!isSuperAdminExists) throw new BadRequestException("No SuperAdmin found!")
      assigneeId = isSuperAdminExists.id
    } else {
      if (!claimExists.assignedTo) throw new BadRequestException('Assign User first!');
      assigneeId = claimExists.assignedTo
    }

    if (patientId) {
      const patient = await this.prisma.patient.findFirst({
        where: { id: patientId, ...(hospitalScope && { hospitalUserId: hospitalScope }) },
        select: { id: true }
      });
      if (!patient) throw new BadRequestException('Invalid patient ID');
    }

    let settlementData: any = {};

    if (rest?.status === "SETTLED") {
      // The settlement date is when the claim was first settled (for a loaded
      // claim, the payment date from the client's sheet). Re-saving the
      // settlement popup, which sends no date, must not move it to today.
      settlementData = {
        ...(!rest?.settlementDate && !claimExists.settlementDate && { settlementDate: new Date() }),
        updatedSettlementDate: new Date()
      };
    }

    const updatedClaim = await this.prisma.insuranceRequest.update({
      where,
      data: {
        ...rest,
        // ...(assignedTo && { user: { connect: { id: assignedTo } } }),
        ...settlementData,
        ...(patientId && { patient: { connect: { id: patientId } } })
      },
      include: {
        patient: { select: { id: true, name: true, hospital: { select: { id: true } } } },
      },
    });

    if (!updatedClaim) throw new BadRequestException("Failed to update claim!")
    const patientHospitalId = updatedClaim.patient.hospital.id

    await this.commonService.logActivity(
      uploadedBy,
      `${userName} updated claim ${updatedClaim.refNumber}`,
      "InsuranceRequest",
      updatedClaim.id,
    );

    // notify and create comment for hospital and assignee
    const notifyAndHistoryPayload = {
      userId: uploadedBy,
      insuranceRequestId: updatedClaim.id
    }

    // rest.status, not data.status: a SETTLED re-save on an invoiced claim was
    // dropped above and is not a status change
    if (rest.status && claimExists.status !== rest.status) {
      const message = `${userName} updated status from ${CLAIM_STATUS_LABELS[claimExists.status]} to ${CLAIM_STATUS_LABELS[rest.status]} for ${updatedClaim.refNumber}`
      // A move into or within Larisha's invoicing goes to the activity log only.
      // notifyClaimEvent would post it to the claim's chat and notify the
      // hospital, announcing the very statuses they are shown as "Settled".
      if (isStatusHiddenFromHospital(rest.status) || isStatusHiddenFromHospital(claimExists.status)) {
        await this.commonService.logActivity(uploadedBy, message, 'InsuranceRequest', updatedClaim.id)
      } else {
        await this.commonService.notifyClaimEvent({
          ...notifyAndHistoryPayload,
          message
        })
      }
    }

    if (data.isPreAuth !== undefined && data.isPreAuth !== claimExists.isPreAuth) {
      const message = `${userName} marked pre-auth as ${data.isPreAuth ? 'done' : 'not done'} for ${updatedClaim.refNumber}`
      await this.commonService.notifyClaimEvent({
        ...notifyAndHistoryPayload,
        message
      })
    }

    if (documents?.length) {
      const newDocs = documents.filter(doc => !doc.id);
      const existingDocs = documents.filter(doc => doc.id);

      if (newDocs?.length) {
        createdDocuments = await this.prisma.document.createManyAndReturn({
          data: newDocs.map((document) => ({
            ...document,
            uploadedBy,
            insuranceRequestId: updatedClaim.id,
            remark: document.remark ? document.remark : undefined
          })),
          select: { id: true, insuranceRequestId: true, fileName: true, type: true }
        })

        if (!createdDocuments.length) throw new BadRequestException("Failed to create documents!")
        const message = `${userName} added ${createdDocuments.length} document(s) for ${updatedClaim.refNumber}`
        await this.commonService.notifyClaimEvent({
          ...notifyAndHistoryPayload,
          message
        })
      }

      if (existingDocs?.length) {
        updatedDocuments = await Promise.all(
          existingDocs.map(async doc => {
            const existing = await this.prisma.document.findUnique({ where: { id: doc.id } });
            if (!existing || existing.insuranceRequestId !== updatedClaim.id) {
              throw new BadRequestException(`Invalid document ID: ${doc.id}`);
            }

            return this.prisma.document.update({
              where: { id: doc.id },
              data: {
                fileName: doc.fileName,
                type: doc.type,
                uploadedBy,
                remark: doc.remark ? doc.remark : undefined
              },
              select: { id: true, insuranceRequestId: true, fileName: true, type: true }
            });
          })
        );
        if (!updatedDocuments.length) throw new BadRequestException("Failed to update documents!")

        const message = `${userName} modified ${updatedDocuments.length} document(s) for ${updatedClaim.refNumber}`
        await this.commonService.notifyClaimEvent({
          ...notifyAndHistoryPayload,
          message
        })
      }
    }

    return {
      id: updatedClaim.id,
      refNumber: updatedClaim.refNumber,
      doctorName: updatedClaim.doctorName,
      tpaName: updatedClaim.tpaName,
      insuranceCompany: updatedClaim.insuranceCompany,
      documents: documents?.length ? [...createdDocuments, ...updatedDocuments] : undefined
    };
  }

  async remove(refNumber: string, hospitalScope?: string): Promise<InsuranceRequest> {
    const isStatusClaimDraft = await this.prisma.insuranceRequest.findFirst({
      where: {
        refNumber,
        status: ClaimStatus.DRAFT,
        ...(hospitalScope && { patient: { hospitalUserId: hospitalScope } })
      },
      select: { id: true, documents: { select: { fileName: true } } }
    })

    if (!isStatusClaimDraft) throw new BadRequestException("Claim not found or not a draft claim!")

    const [delDocuments, delInsuranceRequest] = await this.prisma.$transaction([
      this.prisma.document.deleteMany({ where: { insuranceRequestId: isStatusClaimDraft.id } }),
      this.prisma.insuranceRequest.delete({ where: { refNumber } })
    ])
    try {
      if (delDocuments.count > 0) {
        const docsToBeDeletedFromS3 = isStatusClaimDraft.documents.map(doc => doc.fileName)
        await this.fileService.deleteMultipleFiles(docsToBeDeletedFromS3)
      }
    } catch (error) {
      console.error("FROM_INSURANCE_REQUEST_DELETE_S3: ", error)
    }
    return delInsuranceRequest
  }
}