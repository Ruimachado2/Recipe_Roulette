export function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const jwtSecret = env.JWT_SECRET || (production ? '' : 'dev-only-insecure-secret');
  if (!jwtSecret) throw new Error('JWT_SECRET must be set when NODE_ENV=production');

  return {
    production,
    port: Number(env.PORT || 3000),
    dbFile: env.DB_FILE || 'data/recipes.db',
    uploadDir: env.UPLOAD_DIR || 'data/uploads',
    jwtSecret,
    publicBaseUrl: (env.PUBLIC_BASE_URL || '').replace(/\/+$/, ''),
    whatsappNumber: env.WHATSAPP_NUMBER || '',
    whatsappSandboxKeyword: env.WHATSAPP_SANDBOX_KEYWORD || '',
    twilioAccountSid: env.TWILIO_ACCOUNT_SID || '',
    twilioAuthToken: env.TWILIO_AUTH_TOKEN || '',
  };
}
