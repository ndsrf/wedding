/**
 * Template module exports
 */

// Defaults
export {
  getDefaultTemplate,
  getAllDefaultTemplates,
  DEFAULT_TEMPLATES,
  type DefaultTemplate,
  type TemplateDefaults,
} from "./defaults";

// Renderer
export {
  renderTemplate,
  getPlaceholders,
  hasAllPlaceholders,
  getAvailablePlaceholders,
  type TemplateVariables,
} from "./renderer";

// Validation
export {
  createTemplateSchema,
  updateTemplateSchema,
  listTemplatesQuerySchema,
  previewTemplateSchema,
  validateCreateTemplate,
  validateUpdateTemplate,
  validateListTemplatesQuery,
  validatePreviewTemplate,
  type CreateTemplateRequest,
  type UpdateTemplateRequest,
  type ListTemplatesQuery,
  type PreviewTemplateRequest,
} from "./validation";

// WhatsApp Mapper
export {
  WHATSAPP_VARIABLE_MAPPING,
  mapToWhatsAppVariables,
  getWhatsAppVariableMappingDisplay,
} from "./whatsapp-mapper";

// RSVP question variables
export {
  getQuestionPlaceholders,
  buildQuestionVariables,
  buildSampleQuestionVariables,
  supportsQuestionVariables,
  QUESTION_VARIABLE_KEYS,
  QUESTION_VARIABLE_TEMPLATE_TYPES,
  WEDDING_QUESTION_CONFIG_SELECT,
  FAMILY_QUESTION_ANSWERS_SELECT,
  MEMBER_QUESTION_ANSWERS_SELECT,
  type QuestionPlaceholder,
  type WeddingQuestionConfig,
  type FamilyQuestionAnswers,
} from "./question-variables";
