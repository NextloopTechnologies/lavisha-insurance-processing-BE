import { Injectable } from '@nestjs/common';
import { ClaimStatus, Prisma, Role } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { FilterDashboardDto } from './dto/filter-dashboard.dto';
import { percent, subtractMonths } from 'src/common/utils/general.utils';
import {
  CLAIM_STAGES,
  CLAIM_STATUS_LABELS,
  expandStatusFilterForHospital,
  isStatusHiddenFromHospital,
  SETTLED_OR_BEYOND,
} from 'src/common/constants/claim-status.constants';

@Injectable()
export class DashboardService {
  constructor(private prisma: PrismaService) {}

  /**
   * Claim counts per status and per stage (every status belongs to one stage).
   * percentageSettled / Enhancement / Pending are kept for older clients.
   *
   * `hideInvoicing` is what keeps Larisha's invoicing off a hospital's
   * dashboard. Without it the Invoicing stage comes back with its own counts --
   * which is the very thing maskStatusForHospital hides on the claim itself --
   * and an invoiced claim drops out of their settled count, so their own
   * numbers would stop adding up.
   */
  async statusBreakdown(
    claimWhere: Prisma.InsuranceRequestWhereInput,
    { hideInvoicing = false }: { hideInvoicing?: boolean } = {},
  ) {
    const grouped = await this.prisma.insuranceRequest.groupBy({
      by: ['status'],
      where: claimWhere,
      _count: { _all: true },
    })
    const rawCountOf = (status: ClaimStatus) =>
      grouped.find((g) => g.status === status)?._count._all ?? 0

    // for a hospital, a status counts every real status masked to it, so an
    // invoiced claim is counted as settled rather than disappearing
    const countOf = (status: ClaimStatus) =>
      hideInvoicing
        ? expandStatusFilterForHospital(status).reduce((sum, real) => sum + rawCountOf(real), 0)
        : rawCountOf(status)

    const total = grouped.reduce((sum, g) => sum + g._count._all, 0)
    const visible = (status: ClaimStatus) => !hideInvoicing || !isStatusHiddenFromHospital(status)

    const claimsByStage = CLAIM_STAGES
      .map((stage) => {
        const statuses = stage.statuses.filter(visible).map((status) => ({
          status,
          label: CLAIM_STATUS_LABELS[status],
          count: countOf(status),
        }))
        const count = statuses.reduce((sum, s) => sum + s.count, 0)
        return { key: stage.key, label: stage.label, count, percentage: percent(total, count), statuses }
      })
      // a stage whose every status is hidden must not appear at all: an empty
      // "Invoicing" stage would still tell a hospital that invoicing exists
      .filter((stage) => stage.statuses.length > 0)

    return {
      claimsByStage,
      claimsByStatus: Object.values(ClaimStatus).filter(visible).map((status) => ({
        status,
        label: CLAIM_STATUS_LABELS[status],
        count: countOf(status),
      })),
      percentageSettled: percent(total, countOf(ClaimStatus.SETTLED)),
      percentageEnhancement: percent(total, countOf(ClaimStatus.ENHANCEMENT)),
      percentagePending: percent(total, countOf(ClaimStatus.PENDING)),
    }
  }

  async adminDashboard(
    filter: FilterDashboardDto
  ) {
    const { fromDate, toDate, hospitalUserId } = filter

    const claimWhere: Prisma.InsuranceRequestWhereInput= {
      ...(hospitalUserId ? { patient: { hospitalUserId } }: undefined),
      createdAt: {
        gte: new Date(fromDate),
        lte: new Date(toDate),
      }
    }

    const [monthlyClaims, totalSettlements, totalPatients ] = await Promise.all([
      this.prisma.insuranceRequest.count({ where: claimWhere }),
      this.prisma.insuranceRequest.count({
        where: {
          ...claimWhere,
          // a claim Larisha has invoiced is still a settlement, so the total
          // must not fall as invoices go out
          status: { in: SETTLED_OR_BEYOND }
        },
      }),
      this.prisma.patient.count({
        where: {
          ...(hospitalUserId ? { hospitalUserId } : undefined),
          createdAt: {
            gte: new Date(fromDate),
            lte: new Date(toDate),
          },
        },
      })
    ])

    const breakdown = await this.statusBreakdown(claimWhere);

    const [threeMonths, sixMonths, nineMonths, oneYear] = await Promise.all([
      await this.prisma.user.count({
        where: { 
          role: Role.HOSPITAL,
          createdAt: {
            gte: subtractMonths(toDate, 3),
            lte: new Date(toDate) 
          } 
        }
      }),
      await this.prisma.user.count({
        where: { role: Role.HOSPITAL,
          createdAt: {
            gte: subtractMonths(toDate, 6),
            lte: new Date(toDate) 
          }  
        }
      }),
      await this.prisma.user.count({
        where: { role: Role.HOSPITAL,
          createdAt: {
            gte: subtractMonths(toDate, 9),
            lte: new Date(toDate) 
          }  
        }
      }),
      await this.prisma.user.count({
        where: { role: Role.HOSPITAL,
          createdAt: {
            gte: subtractMonths(toDate, 12),
            lte: new Date(toDate) 
          }  
        }
      }) 
    ])
    
    return {
      monthlyClaims,
      totalSettlements,
      totalPatients,
      totalClaims: monthlyClaims,
      ...breakdown,
      threeMonths,
      sixMonths,
      nineMonths,
      oneYear
    }
  }

  async hospitalDashboard(
    hospitalUserId: string, 
    filter: FilterDashboardDto
  ) {
    const { fromDate, toDate } = filter;

    // Find all patients and claims created by this hospital
    const claimWhere: Prisma.InsuranceRequestWhereInput= {
      patient: {
        hospitalUserId
      },
      createdAt: {
        gte: new Date(fromDate),
        lte: new Date(toDate),
      }
    }
  
    // 1. Total claims, active claims and total Patients
    const [totalClaims, activeClaims, totalPatients ] = await Promise.all([
      this.prisma.insuranceRequest.count({ where: claimWhere }),
      this.prisma.insuranceRequest.count({
        where: {
          ...claimWhere,
          status: {
            notIn: [
              ClaimStatus.DRAFT,
              ClaimStatus.DENIED,
              // a claim Larisha has invoiced is not still in flight
              ...SETTLED_OR_BEYOND,
            ]
          },
        },
      }),
      this.prisma.patient.count({
        where: {
          hospitalUserId,
          createdAt: {
            gte: new Date(fromDate),
            lte: new Date(toDate),
          },
        },
      })
    ])

    const breakdown = await this.statusBreakdown(claimWhere, { hideInvoicing: true });

    const claimsByTPA = await this.prisma.insuranceRequest.groupBy({
      by: ['tpaName'],
      where: claimWhere,
      _count: { _all: true },
    });

    const claimsByInsurance = await this.prisma.insuranceRequest.groupBy({
      by: ['insuranceCompany'],
      where: claimWhere,
      _count: { _all: true },
    });

    // average settlement amount based on percentage
    const allSettlementAmounts = await this.prisma.insuranceRequest.findMany({
      where: {
        ...claimWhere,
        // an invoiced claim is still settled for the hospital: without this, a
        // claim drops out of their average the moment Larisha raises an invoice
        status: { in: SETTLED_OR_BEYOND },
        settlementAmount: { not: null },
        actualQuotedAmount: { not: null },
      },
      select: {
        settlementAmount: true,
        actualQuotedAmount: true
      },
    });

    const validPercentages = allSettlementAmounts
      .map(r => {
        const settled = parseFloat(r.settlementAmount);
        const quoted = parseFloat(r.actualQuotedAmount);
        if (isNaN(settled) || isNaN(quoted) || quoted === 0) return null;
        return (settled / quoted) * 100;
      })
      .filter(p => p !== null);

    const averageSettlementPercentage = validPercentages.length 
    ? (validPercentages.reduce((a, b) => a + b, 0) / validPercentages.length).toFixed(2)
    : "0.00";

    return {
      activeClaims,
      totalPatients,
      averageSettlementPercentage,
      totalClaims,
      ...breakdown,
      claimsByTPA: claimsByTPA.map((t) => ({ name: t.tpaName ?? 'Not specified', count: t._count._all })),
      claimsByInsuranceCompany: claimsByInsurance.map((i) => ({
        name: i.insuranceCompany ?? 'Not specified',
        count: i._count._all,
      })),
    };
  }
}
