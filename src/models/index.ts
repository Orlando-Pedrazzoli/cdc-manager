// 📄 src/models/index.ts
// =============================================================================
// CDC Clínicas — Registo central de models
// -----------------------------------------------------------------------------
// Importar de '@/models' garante que TODOS os schemas ficam registados no
// Mongoose antes de qualquer populate() — evita o clássico
// "MissingSchemaError: Schema hasn't been registered for model X"
// quando um populate toca um model ainda não importado nesse request.
// =============================================================================

export { default as User } from './User';
export { default as ActivationCode } from './ActivationCode';
export { default as Patient } from './Patient';
export { default as Doctor } from './Doctor';
export { default as Appointment } from './Appointment';
export { default as TreatmentType } from './TreatmentType';
export { default as TreatmentPlan } from './TreatmentPlan';
export { default as Procedure } from './Procedure';
export { default as ClinicalRecord } from './ClinicalRecord';
export { default as AnamnesisRevision } from './AnamnesisRevision';
export { default as AnamnesisDraft } from './AnamnesisDraft';
export { default as Odontogram } from './Odontogram';
export { default as TreatmentNote } from './TreatmentNote';
export { default as Document } from './Document';
export { default as Invoice } from './Invoice';
export { default as LegacyInvoice } from './LegacyInvoice';
export { default as Product } from './Product';
export { default as SaleProduct } from './SaleProduct';
export { default as ProductSale } from './ProductSale';
export { default as ExpiryItem } from './ExpiryItem';
export { default as KnowledgeArticle } from './KnowledgeArticle';
export { default as Warehouse } from './Warehouse';
export { default as StockMovement } from './StockMovement';
export { default as StockLevel } from './StockLevel';
export { default as StockCount } from './StockCount';
export { default as Waitlist } from './Waitlist';
export { default as Recall } from './Recall';
export { default as Notification } from './Notification';
export { default as AuditLog } from './AuditLog';
export { default as CommissionAdjustment } from './CommissionAdjustment';
export { default as Supplier } from './Supplier';
export { default as DocumentTemplate } from './DocumentTemplate';
export { default as Employee } from './Employee';
export {
  default as Clinic,
  getActiveClinics,
  getClinicBySlug,
  getClinicById,
} from './Clinic';
export {
  default as Organization,
  getOrganization,
  DEFAULT_BRAND,
} from './Organization';
