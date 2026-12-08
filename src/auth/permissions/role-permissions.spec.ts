import { Role } from '@prisma/client';
import { Permission } from './permissions.enum';
import { RolePermissions } from './role-permissions';

const ADMIN_ROLES = [Role.SUPER_ADMIN, Role.ADMIN];
const HOSPITAL_ROLES = [Role.HOSPITAL, Role.HOSPITAL_MANAGER];

describe('RolePermissions', () => {
  it('covers every role', () => {
    for (const role of Object.values(Role)) {
      expect(RolePermissions[role]).toBeDefined();
    }
  });

  it('grants no permission twice to the same role', () => {
    for (const role of Object.values(Role)) {
      const granted = RolePermissions[role];
      expect([...new Set(granted)]).toHaveLength(granted.length);
    }
  });

  /**
   * Larisha's invoicing is hidden from hospitals. The guard is the only thing
   * standing between a hospital user and the billing endpoints, so this is the
   * assertion that matters most in this file.
   */
  describe('claim billing', () => {
    const BILLING = [Permission.CLAIM_BILLING_READ, Permission.CLAIM_BILLING_UPDATE];

    it.each(HOSPITAL_ROLES)('is never granted to %s', (role) => {
      for (const permission of BILLING) {
        expect(RolePermissions[role]).not.toContain(permission);
      }
    });

    it.each(ADMIN_ROLES)('is granted to %s', (role) => {
      for (const permission of BILLING) {
        expect(RolePermissions[role]).toContain(permission);
      }
    });
  });
});
