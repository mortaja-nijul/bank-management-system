export const roles = ['customer', 'teller', 'manager', 'loan_officer', 'card_officer', 'support', 'risk_officer', 'auditor', 'admin'] as const;
export type Role = (typeof roles)[number];

/**
 * The one place that decides who can do what.
 * A route asks for a permission. Every role that is not listed gets "403 Forbidden".
 */
export const permissions = {
  'own:bank': ['customer'],                          // own accounts, transfers, loans and complaints
  'account:lookup': ['teller', 'manager', 'risk_officer', 'auditor'],
  'account:list': ['manager', 'auditor'],
  'account:manage': ['manager'],                     // approve, freeze, unfreeze, close
  'cash:handle': ['teller'],                         // drawer, deposits, withdrawals
  'cash:approve': ['manager'],                       // large cash and drawer differences
  'loan:view': ['loan_officer', 'manager', 'auditor'],
  'loan:review': ['loan_officer'],                   // first check
  'loan:approve': ['manager'],                       // final decision, always a second person
  'card:view': ['card_officer', 'manager', 'auditor'],
  'card:review': ['card_officer'],                   // applications and wrong charges
  'card:approve': ['manager'],                       // large limits need a second person
  'debit:issue': ['card_officer'],                   // new debit cards
  'cheque:handle': ['teller'],                       // give cheque books, pay cheques
  'kyc:review': ['manager'],                         // customer papers
  'credit:view': ['loan_officer', 'card_officer', 'manager'],
  'calendar:move': ['card_officer', 'manager'],      // demo bank only
  'complaint:handle': ['support'],
  'complaint:escalated': ['manager'],                // only complaints that passed their deadline
  'customer:contact': ['support'],                   // name and email, never a balance
  'risk:handle': ['risk_officer'],                   // suspicious transfers, locked customers, pausing a service
  'user:manage': ['admin'],                          // staff logins, never money
  'audit:view': ['auditor', 'admin'],
  'ledger:check': ['auditor'],
  'report:view': ['manager', 'auditor'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof permissions;
export const can = (role: Role, permission: Permission) => (permissions[permission] as readonly Role[]).includes(role);
export const permissionsOf = (role: Role) => (Object.keys(permissions) as Permission[]).filter((p) => can(role, p));
