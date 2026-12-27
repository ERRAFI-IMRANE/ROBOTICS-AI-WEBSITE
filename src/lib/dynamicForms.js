export const FORM_FIELD_TYPES = [
  { id: "short_text", label: "Short answer" },
  { id: "long_text", label: "Paragraph" },
  { id: "email", label: "Email" },
  { id: "phone", label: "Phone" },
  { id: "number", label: "Number" },
  { id: "date", label: "Date" },
  { id: "select", label: "Dropdown" },
  { id: "radio", label: "Single choice" },
  { id: "checkboxes", label: "Multiple choice" },
  { id: "file", label: "File upload (image / document)" },
];

export const FORM_UPLOAD_BUCKET = "form-uploads";
export const MAX_FORM_FILE_BYTES = 10 * 1024 * 1024;

const IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const DOCUMENT_MIMES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
  "application/zip",
  "application/x-zip-compressed",
];

export const FILE_UPLOAD_MODES = {
  any: {
    id: "any",
    label: "Images & documents (PDF, Word, Excel, PowerPoint, TXT, CSV, ZIP)",
    shortLabel: "Images or documents · max 10 MB",
    mimes: [...IMAGE_MIMES, ...DOCUMENT_MIMES],
    accept: ".jpg,.jpeg,.png,.webp,.gif,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip",
  },
  images: {
    id: "images",
    label: "Images only (JPG, PNG, WebP, GIF)",
    shortLabel: "Images only (JPG, PNG, WebP, GIF) · max 10 MB",
    mimes: IMAGE_MIMES,
    accept: "image/jpeg,image/png,image/webp,image/gif",
  },
  documents: {
    id: "documents",
    label: "Documents only (PDF, Word, Excel, PowerPoint, TXT, CSV, ZIP)",
    shortLabel: "Documents only (PDF, Office, TXT, CSV, ZIP) · max 10 MB",
    mimes: DOCUMENT_MIMES,
    accept: ".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip",
  },
};

const choiceTypes = new Set(["select", "radio", "checkboxes"]);
const typeIds = new Set(FORM_FIELD_TYPES.map((type) => type.id));
export const isChoiceField = (type) => choiceTypes.has(type);
export const isFileField = (type) => type === "file";
export const isFileAnswer = (value) => (
  Boolean(value) && typeof value === "object" && !Array.isArray(value) && typeof value.path === "string" && typeof value.name === "string"
);

export function getFileUploadMode(field) {
  const modeId = Array.isArray(field?.options) ? field.options[0] : "any";
  return FILE_UPLOAD_MODES[modeId] || FILE_UPLOAD_MODES.any;
}

export function formatFileSize(bytes) {
  const value = Number(bytes || 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export function formSlug(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
}

export function newFormField(type = "short_text") {
  const fieldType = typeIds.has(type) ? type : "short_text";
  return {
    id: crypto.randomUUID(),
    field_type: fieldType,
    label: fieldType === "file" ? "Upload file" : "Untitled question",
    description: "",
    placeholder: "",
    required: false,
    options: isChoiceField(fieldType) ? ["Option 1"] : isFileField(fieldType) ? ["any"] : [],
  };
}

const EXTENSION_MIMES = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
  csv: "text/csv",
  zip: "application/zip",
};

function resolveFileMime(file) {
  const declared = String(file?.type || "").toLowerCase();
  if (declared) return declared;
  const ext = String(file?.name || "").split(".").pop().toLowerCase();
  return EXTENSION_MIMES[ext] || "";
}

export function validateFormFile(field, file) {
  if (!file) return "";
  if (file.size <= 0) return "The selected file is empty.";
  if (file.size > MAX_FORM_FILE_BYTES) return "File must be 10 MB or smaller.";
  const mode = getFileUploadMode(field);
  const type = resolveFileMime(file);
  if (!type || !mode.mimes.includes(type)) {
    return `Allowed files: ${mode.shortLabel}.`;
  }
  return "";
}

export function validateFormDraft(form, fields) {
  const title = String(form?.title || "").trim();
  const slug = formSlug(form?.slug);
  if (!title) throw new Error("Add a form title.");
  if (!slug) throw new Error("Add a valid form URL.");
  if (!Array.isArray(fields) || !fields.length) throw new Error("Add at least one question.");
  const normalizedFields = fields.map((field) => {
    const label = String(field.label || "").trim();
    if (!label) throw new Error("Every question needs a label.");
    if (!typeIds.has(field.field_type)) throw new Error(`“${label}” has an invalid field type.`);
    let options = [];
    if (isChoiceField(field.field_type)) {
      options = [...new Set((field.options || []).map((option) => String(option).trim()).filter(Boolean))];
      if (!options.length) throw new Error(`Add an option to “${label}”.`);
    } else if (isFileField(field.field_type)) {
      const mode = getFileUploadMode(field);
      options = [mode.id];
    }
    return { ...field, label, options, required: field.required === true };
  });
  return { form: { ...form, title, slug }, fields: normalizedFields };
}

export function validatePublicAnswers(fields, answers) {
  const errors = {};
  fields.forEach((field) => {
    const value = answers[field.id];
    if (isFileField(field.field_type)) {
      const hasFile = Boolean(value && (isFileAnswer(value) || value instanceof File));
      if (field.required && !hasFile) errors[field.id] = "Please upload a file.";
      if (value instanceof File) {
        const fileError = validateFormFile(field, value);
        if (fileError) errors[field.id] = fileError;
      }
      return;
    }
    const empty = Array.isArray(value) ? !value.length : !String(value ?? "").trim();
    if (field.required && empty) errors[field.id] = "This question is required.";
    if (!empty && field.field_type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value))) errors[field.id] = "Enter a valid email address.";
    if (!empty && field.field_type === "number" && !/^-?\d+(\.\d+)?$/.test(String(value))) errors[field.id] = "Enter a valid number.";
  });
  return errors;
}

const sanitizeFileName = (name) => {
  const raw = String(name || "file").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const clean = raw.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "");
  return (clean || "file").slice(0, 120);
};

export async function uploadPublicFormFile(client, formId, fieldId, file) {
  const extSafeName = sanitizeFileName(file.name);
  const contentType = resolveFileMime(file);
  const path = `${formId}/${fieldId}/${crypto.randomUUID()}-${extSafeName}`;
  const { error } = await client.storage.from(FORM_UPLOAD_BUCKET).upload(path, file, {
    contentType,
    upsert: false,
  });
  if (error) {
    const message = String(error.message || "");
    if (message.toLowerCase().includes("bucket") || error.statusCode === "404") {
      throw new Error("Run supabase/migration_dynamic_forms_file_upload.sql in Supabase SQL Editor first.");
    }
    throw new Error(message || "The file could not be uploaded.");
  }
  return {
    path,
    name: String(file.name || extSafeName).slice(0, 255),
    size: Number(file.size),
    type: contentType,
  };
}

export async function getSignedFormFileUrl(client, path) {
  if (!path) return "";
  const { data, error } = await client.storage.from(FORM_UPLOAD_BUCKET).createSignedUrl(path, 3600);
  if (error) throw new Error(error.message || "Could not open the uploaded file.");
  return data?.signedUrl || "";
}

const readCount = (value) => Array.isArray(value) ? Number(value[0]?.count || 0) : Number(value || 0);

export async function listAdminForms(client) {
  const { data, error } = await client.from("forms")
    .select("*,form_fields(count),form_submissions(count)").order("updated_at", { ascending: false });
  if (error) throw new Error(error.message || "Forms could not be loaded.");
  return (data || []).map((form) => ({ ...form, field_count: readCount(form.form_fields), response_count: readCount(form.form_submissions) }));
}

export async function readAdminForm(client, formId) {
  const [formResult, fieldResult] = await Promise.all([
    client.from("forms").select("*").eq("id", formId).single(),
    client.from("form_fields").select("*").eq("form_id", formId).order("position"),
  ]);
  if (formResult.error) throw new Error(formResult.error.message || "Form could not be loaded.");
  if (fieldResult.error) throw new Error(fieldResult.error.message || "Form questions could not be loaded.");
  return { form: formResult.data, fields: fieldResult.data || [] };
}

export async function saveAdminForm(client, form, fields) {
  const clean = validateFormDraft(form, fields);
  const { data, error } = await client.rpc("save_admin_form", {
    p_form_id: clean.form.id || null, p_slug: clean.form.slug, p_title: clean.form.title,
    p_description: clean.form.description || "", p_status: clean.form.status || "draft",
    p_submit_button_label: clean.form.submit_button_label || "Submit response",
    p_success_message: clean.form.success_message || "Your response has been submitted.",
    p_fields: clean.fields,
  });
  if (error) {
    if (error.code === "PGRST202") throw new Error("Run supabase/migration_dynamic_forms.sql in Supabase before creating forms.");
    if (String(error.message || "").includes("Invalid field type")) {
      throw new Error("Run supabase/migration_dynamic_forms_file_upload.sql in Supabase SQL Editor first.");
    }
    throw new Error(error.message || "Form could not be saved.");
  }
  if (!data?.id) throw new Error("Supabase did not confirm the saved form.");
  return data;
}

export async function deleteAdminForm(client, formId) {
  const { data, error } = await client.from("forms").delete().eq("id", formId).select("id").maybeSingle();
  if (error) throw new Error(error.message || "Form could not be deleted.");
  if (String(data?.id) !== String(formId)) throw new Error("Supabase did not confirm the deleted form.");
}

export async function listFormResponses(client, formId) {
  const { data, error } = await client.from("form_submissions").select("id,answers,submitted_at").eq("form_id", formId).order("submitted_at", { ascending: false });
  if (error) throw new Error(error.message || "Responses could not be loaded.");
  return data || [];
}

export async function readPublicForm(client, slug) {
  const { data, error } = await client.from("forms")
    .select("id,slug,title,description,status,submit_button_label,success_message,form_fields(id,field_type,label,description,placeholder,required,options,position)")
    .eq("slug", slug).eq("status", "published").maybeSingle();
  if (error) throw new Error(error.message || "This form could not be loaded.");
  if (!data) return null;
  return { ...data, form_fields: [...(data.form_fields || [])].sort((a, b) => a.position - b.position) };
}

export async function submitPublicForm(client, slug, fields, answers, formId = "", onUploading = null) {
  const errors = validatePublicAnswers(fields, answers);
  if (Object.keys(errors).length) return { errors };

  const payload = {};
  const hasPendingFiles = fields.some((field) => isFileField(field.field_type) && answers[field.id] instanceof File);
  if (hasPendingFiles && onUploading) onUploading(true);

  try {
    for (const field of fields) {
      const value = answers[field.id];
      if (isFileField(field.field_type)) {
        if (value instanceof File) {
          payload[field.id] = await uploadPublicFormFile(client, formId, field.id, value);
        } else if (isFileAnswer(value)) {
          payload[field.id] = value;
        } else {
          payload[field.id] = null;
        }
      } else {
        payload[field.id] = value ?? (field.field_type === "checkboxes" ? [] : "");
      }
    }
  } finally {
    if (hasPendingFiles && onUploading) onUploading(false);
  }

  const { data, error } = await client.rpc("submit_public_form", { p_slug: slug, p_answers: payload });
  if (error) throw new Error(error.message || "Your response could not be submitted.");
  if (!data) throw new Error("Supabase did not confirm your response.");
  return { id: data, errors: {} };
}
