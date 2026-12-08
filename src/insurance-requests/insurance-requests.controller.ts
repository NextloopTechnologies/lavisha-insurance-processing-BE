import { Controller, Get, Post, Body, Patch, Param, Delete, Query, UseGuards, Request } from '@nestjs/common';
import { InsuranceRequestsService } from './insurance-requests.service';
import { CreateInsuranceRequestDto } from './dto/create-insurance-request.dto';
import { UpdateInsuranceRequestDto } from './dto/update-insurance-request.dto';
import { InsuranceRequest, Prisma, Role } from '@prisma/client';
import { FindAllInsuranceRequestDto } from './dto/find-all-insurance-request.dto';
import { JwtAuthGuard } from 'src/auth/jwt-auth.guard';
import { PaginatedResult } from 'src/common/interfaces/paginated-result.interface';
import { MutateResponseInsuranceRequestDto } from './dto/mutate-response-insurance-requests.dto';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AddAssigneeInsuranceRequestDto } from './dto/assign-insurance-requests.dto';
import { Permissions } from 'src/auth/permissions/permissions.decorator';
import { Permission } from 'src/auth/permissions/permissions.enum';
import { getHospitalScope, RequestUser } from 'src/common/utils/access.utils';
import { expandStatusFilterForHospital } from 'src/common/constants/claim-status.constants';

@Controller('claims')
@ApiTags('Claims')
@ApiBearerAuth('access_token')
export class InsuranceRequestsController {
  constructor(private readonly insuranceRequestsService: InsuranceRequestsService) {}

  @Post()
  @Permissions(Permission.CLAIM_CREATE)
  @ApiOperation({ summary: 'Create an insurance request' })
  @ApiBody({ type: CreateInsuranceRequestDto })
  @ApiResponse({ status: 201, type: MutateResponseInsuranceRequestDto })
  create(
    @Request() req: { user: RequestUser },
    @Body() createInsuranceRequestDto: CreateInsuranceRequestDto
  ): Promise<MutateResponseInsuranceRequestDto> {
    const { userId: uploadedBy, name: userName } = req.user
    return this.insuranceRequestsService.create(createInsuranceRequestDto, uploadedBy, userName, getHospitalScope(req.user));
  }

  @Get()
  @Permissions(Permission.CLAIM_LIST)
  @ApiOperation({ summary: 'Get all insurance requests (paginated)' })
  @ApiResponse({ status: 200, description: 'Paginated list of insurance requests' })
  findAll(
    @Request() req,
    @Query() query: FindAllInsuranceRequestDto
  ): Promise<PaginatedResult<InsuranceRequest>> {
    const { userId, role, hospitalId } = req.user
    const { skip, take, sortBy, sortOrder, 
      refNumber, doctorName, insuranceCompany, tpaName, assigneeName,
      patientName,hospitalName,status, createdFrom, createdTo
    } = query;
    let hospitalUserId:string

    if(role===Role.HOSPITAL) hospitalUserId = userId
    else if(role===Role.HOSPITAL_MANAGER) hospitalUserId = hospitalId

    const where: Prisma.InsuranceRequestWhereInput = {};

    if(![Role.SUPER_ADMIN, Role.ADMIN].includes(role)) where.patient = { hospitalUserId }

      if (patientName || hospitalName || refNumber) {
      where.OR = [
        ...(refNumber    ? [{ refNumber: { contains: refNumber, mode: 'insensitive' as const } }] : []),
        ...(patientName  ? [{ patient: { name: { contains: patientName, mode: 'insensitive' as const } } }] : []),
        ...(hospitalName ? [{ patient: { hospital: { name: { contains: hospitalName, mode: 'insensitive' as const } } } }] : []),
      ]
    }
    // if (refNumber) where.refNumber = { contains: refNumber, mode: 'insensitive' };
    if (doctorName) where.doctorName = { contains: doctorName, mode: 'insensitive' };
    if (insuranceCompany) where.insuranceCompany = { contains: insuranceCompany, mode: 'insensitive' };
    if (tpaName) where.tpaName = { contains: tpaName, mode: 'insensitive' };
    if (assigneeName) where.assignee = { name: { contains: assigneeName, mode: 'insensitive' }};
    // if (patientName) where.patient = { name: { contains: patientName, mode: 'insensitive' }};
    // A hospital sees the invoicing statuses as SETTLED, so filtering on SETTLED
    // has to match those rows too or their own claims drop out of the list.
    if (status  && status.length > 0) {
      const isHospitalView = ![Role.SUPER_ADMIN, Role.ADMIN].includes(role);
      where.status = {
        in: isHospitalView
          ? [...new Set(status.flatMap(expandStatusFilterForHospital))]
          : status
      };
    }
    if (createdFrom || createdTo) {
      where.createdAt = {
        ...(createdFrom && { gte: new Date(createdFrom) }),
        ...(createdTo && { lte: new Date(createdTo) }),
      };
    }

    const orderBy = sortBy ? { [sortBy]: sortOrder } : undefined;

    return this.insuranceRequestsService.findAll({ skip, take, where, orderBy, viewerRole: role });
  }
  

  @Get(':refNumber')
  @Permissions(Permission.CLAIM_READ)
  @ApiOperation({ summary: 'Get one insurance request by ref number' })
  @ApiParam({ name: 'refNumber', example: 'CLM-00001' })
  @ApiResponse({ status: 200, description: 'Insurance request detail' })
  findOne(
    @Request() req,
    @Param('refNumber') refNumber: string
  ): Promise<InsuranceRequest | null> {
    const { userId, role, hospitalId } = req.user
    let hospitalUserId:string

    if(role===Role.HOSPITAL) hospitalUserId = userId
    else if(role===Role.HOSPITAL_MANAGER) hospitalUserId = hospitalId

    return this.insuranceRequestsService.findOne({
      refNumber,
      ...(![Role.SUPER_ADMIN, Role.ADMIN].includes(role) ? { patient: { hospitalUserId }} : undefined )
    }, role)
  }

  @Patch('assign/:refNumber')
  @Permissions(Permission.CLAIM_ASSIGN)
  @ApiOperation({ summary: 'Assign claim by ref number and assignee id' })
  @ApiResponse({ status: 200 })
  assignClaim(
    @Request() req,
    @Param('refNumber') refNumber: string, 
    @Body() addAssigneeInsuranceRequestDto: AddAssigneeInsuranceRequestDto
  ): Promise<Partial<InsuranceRequest>>| string{
    const { userId, name:userName } = req.user;

    return this.insuranceRequestsService.assignClaim({
      where: { 
        refNumber
      }, 
      data: addAssigneeInsuranceRequestDto,
      userId,
      userName
    });
  }

  @Patch(':refNumber')
  @Permissions(Permission.CLAIM_UPDATE)
  @ApiOperation({ summary: 'Update insurance request by ref number, consider Create schema with all fields as optional.' })
  @ApiResponse({ status: 200, type: MutateResponseInsuranceRequestDto })
  update(
    @Request() req: { user: RequestUser },
    @Param('refNumber') refNumber: string, 
    @Body() updateInsuranceRequestDto: UpdateInsuranceRequestDto
  ): Promise<MutateResponseInsuranceRequestDto> {
    const { userId, name: userName, role } = req.user
    const hospitalScope = getHospitalScope(req.user)

    return this.insuranceRequestsService.update({
      where: {
        refNumber,
        ...(hospitalScope && { patient: { hospitalUserId: hospitalScope } })
      },
      data: updateInsuranceRequestDto,
      uploadedBy: userId,
      userName,
      hospitalScope,
      viewerRole: role,
    });
  }

  @Delete(':refNumber')
  @Permissions(Permission.CLAIM_DELETE_DRAFT)
  @ApiOperation({ summary: 'Delete insurance request by ref number' })
  @ApiParam({ name: 'refNumber', example: 'CLM-00001' })
  remove(
    @Request() req: { user: RequestUser },
    @Param('refNumber') refNumber: string
  ) {
    return this.insuranceRequestsService.remove(refNumber, getHospitalScope(req.user));
  }
}
 