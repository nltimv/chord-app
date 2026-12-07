export const PASSWORD = "e2e correct horse";
// The single sign-on server and its stand-in provider (scripts/fake_idp.py).
export const SSO_APP_PORT = Number(process.env.E2E_SSO_PORT ?? 8097);
export const SSO_IDP_PORT = Number(process.env.E2E_IDP_PORT ?? 8098);
