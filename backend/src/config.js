import crypto from 'crypto';

const isProduction = process.env.NODE_ENV === 'production';

let secret = process.env.JWT_SECRET;
if (!secret) {
  if (isProduction) {
    console.warn(
      'WARNING: JWT_SECRET is not set in production. Generating an ephemeral secret; sessions will reset on restart. Set JWT_SECRET in your environment.'
    );
    secret = crypto.randomBytes(32).toString('hex');
  } else {
    secret = 'dev_only_odoo_cafe_pos_local_secret_change_in_prod';
  }
}

export const JWT_SECRET = secret;
export const IS_PRODUCTION = isProduction;

export function getAllowedOrigins() {
  const raw = process.env.ALLOWED_ORIGINS;
  if (!raw || !raw.trim()) {
    return isProduction ? false : true;
  }
  return raw
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
}
