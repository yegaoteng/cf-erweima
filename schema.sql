-- 动态二维码表：二维码图片内容固定指向 /q/<id>，target_url 可随时改
CREATE TABLE IF NOT EXISTS qr_codes (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  target_url  TEXT NOT NULL,
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_qr_codes_created ON qr_codes(created_at DESC);
