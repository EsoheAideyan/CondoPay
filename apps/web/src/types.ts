/** Types matching API JSON responses (camelCase from our routes). */

export type UserRole = 'tenant' | 'admin';
export type UserStatus = 'pending' | 'active' | 'inactive';

export interface User {
  id: string;
  email: string;
  role: UserRole;
  status: UserStatus;
  firstName: string;
  lastName: string;
  phone: string | null;
}

export interface Invoice {
  id: string;
  amount: string;
  due_date: string;
  status: string;
  period_label: string;
  /** Sum of succeeded payments, e.g. "400.00" (computed by the API) */
  amount_paid: string;
  /** amount - amount_paid, e.g. "600.00" */
  balance_due: string;
  building_name?: string;
  unit_no?: string;
  /** Admin view only */
  tenant_email?: string;
  first_name?: string;
  last_name?: string;
}

export type PaymentMethod = 'stripe' | 'paypal' | 'interac' | 'manual';
export type PaymentStatus = 'pending' | 'succeeded' | 'failed' | 'refunded';

export interface Payment {
  id: string;
  amount: string;
  currency: string;
  method: PaymentMethod;
  status: PaymentStatus;
  providerReference: string | null;
  failureReason: string | null;
  createdAt: string;
}

export type MaintenanceStatus = 'open' | 'in_progress' | 'resolved' | 'cancelled';
export type MaintenancePriority = 'low' | 'normal' | 'urgent';

export interface MaintenanceRequest {
  id: string;
  title: string;
  description: string;
  category: string;
  priority: MaintenancePriority;
  status: MaintenanceStatus;
  createdAt: string;
  updatedAt: string;
  buildingName: string | null;
  unitNo: string | null;
  tenantId: string;
  tenantFirstName: string | null;
  tenantLastName: string | null;
  tenantEmail: string | null;
}

/** Admin-managed building (GET /api/buildings) */
export interface Building {
  id: string;
  name: string;
}

export interface TenantRow {
  id: string;
  email: string;
  status: UserStatus;
  firstName: string;
  lastName: string;
  phone: string | null;
  buildingName: string | null;
  unitNo: string | null;
  monthlyRent: string | null;
}
