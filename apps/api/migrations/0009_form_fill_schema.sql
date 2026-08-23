-- Form templates (admin-configured)
CREATE TABLE form_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  category TEXT,
  source_pdf_key TEXT NOT NULL,
  source_pdf_url TEXT NOT NULL,
  is_active INTEGER DEFAULT 1,
  created_at INTEGER DEFAULT (unixepoch() * 1000) NOT NULL,
  updated_at INTEGER DEFAULT (unixepoch() * 1000) NOT NULL
);

-- Field definitions - supports both fillable PDFs (pdf_field_name) and flat PDFs (coordinates)
CREATE TABLE form_fields (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES form_templates(id) ON DELETE CASCADE,
  field_name TEXT NOT NULL,
  field_label TEXT NOT NULL,
  field_type TEXT NOT NULL,
  description TEXT,
  validation_rules TEXT,
  -- For fillable PDFs: the actual field name in the PDF form
  pdf_field_name TEXT,
  -- For flat PDFs: coordinate-based positioning (nullable when using pdf_field_name)
  page_number INTEGER,
  x_position REAL,
  y_position REAL,
  width REAL,
  height REAL,
  font_size REAL DEFAULT 12,
  -- Profile field mapping for pre-fill
  profile_field TEXT,
  display_order INTEGER NOT NULL,
  is_required INTEGER DEFAULT 0,
  created_at INTEGER DEFAULT (unixepoch() * 1000) NOT NULL
);

-- User form submissions (in progress or completed)
CREATE TABLE form_submissions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  template_id TEXT NOT NULL REFERENCES form_templates(id) ON DELETE CASCADE,
  status TEXT DEFAULT 'in_progress',
  field_values TEXT NOT NULL DEFAULT '{}',
  completed_pdf_key TEXT,
  created_at INTEGER DEFAULT (unixepoch() * 1000) NOT NULL,
  updated_at INTEGER DEFAULT (unixepoch() * 1000) NOT NULL
);

-- Indexes for performance
CREATE INDEX form_fields_template_id_idx ON form_fields(template_id);
CREATE INDEX form_submissions_user_id_idx ON form_submissions(user_id);
CREATE INDEX form_submissions_template_id_idx ON form_submissions(template_id);
CREATE INDEX form_submissions_status_idx ON form_submissions(status);
