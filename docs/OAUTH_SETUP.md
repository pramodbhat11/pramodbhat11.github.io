# OAuth 2.0 Setup Guide

## Stack
- Backend: Node.js + Express
- OAuth flow: Authorization Code Flow handled server-side with Google
- Session model: short-lived JWT access token in an `httpOnly` cookie + rotating opaque refresh token in an `httpOnly` cookie

## Folder Structure
```text
wastetowealth/
  app.js
  config/
    passport.js
  docs/
    OAUTH_SETUP.md
  middleware/
    csrf.js
    oauthAuth.js
    requestCookies.js
  models/
    AppSession.js
    AuthRefreshToken.js
  routes/
    users.js
    farmers.js
    companies.js
  utils/
    authSession.js
    authUser.js
    base64url.js
    cookies.js
    crypto.js
    jwt.js
    mongoSessionStore.js
  views/
    login.ejs
    farmerlogin.ejs
    companylogin1.ejs
    farmer-registration.ejs
    company-registration.ejs
  .env.example
```

## Security Choices
- HTTPS only in production. The app rejects non-HTTPS traffic when `NODE_ENV=production`.
- Express session data is stored in MongoDB instead of the default in-memory store.
- Client secrets stay on the server only.
- Access tokens are signed JWTs stored in `httpOnly` cookies.
- Refresh tokens are opaque, rotated, stored hashed in MongoDB, and expire automatically.
- CSRF protection uses a session-backed double-submit token.
- Google provider tokens are encrypted at rest before being stored for revocation.
- JWT validation checks signature, issuer, audience, not-before time, and expiry.

## Google Cloud Setup
1. Create or open a Google Cloud project.
2. Enable the Google Identity / OAuth consent flow for the project.
3. Create OAuth 2.0 credentials for a Web application.
4. Add your redirect URIs:
   - `https://localhost:8080/auth/google/farmer/callback`
   - `https://localhost:8080/auth/google/company/callback`
5. Put the client ID and client secret into `.env`.

## Environment Setup
1. Copy `.env.example` to `.env`.
2. Fill in the required values.
3. Generate strong secrets:
   - `SESSION_SECRET`
   - `AUTH_JWT_SECRET`
   - `AUTH_ENCRYPTION_KEY`
4. Make sure MongoDB is reachable.

## Local HTTPS Setup
This auth flow should be tested over HTTPS.

Options:
1. Use a local reverse proxy such as `ngrok`, `Caddy`, or `local-ssl-proxy`.
2. Point `APP_BASE_URL` and the Google redirect URIs to that HTTPS origin.

## Run
```bash
npm start
```

## Main Auth Endpoints
- `POST /auth/google/farmer/login`
- `POST /auth/google/farmer/register`
- `POST /auth/google/company/login`
- `POST /auth/google/company/register`
- `GET /auth/google/farmer/callback`
- `GET /auth/google/company/callback`
- `POST /auth/refresh`
- `POST /auth/logout`
- `GET /profile?format=json`

## Testing Steps
1. Start the app with valid Google OAuth credentials.
2. Open `/login`.
3. Submit one of the Google login forms.
4. Complete Google consent.
5. Confirm you are redirected back into the app.
6. Check the browser cookies:
   - `access_token` should be `httpOnly`
   - `refresh_token` should be `httpOnly`
   - `csrf_token` should be present for form/API posts
7. Call `/profile?format=json` after login and verify the returned user profile.
8. Wait for the access token to expire or shorten `AUTH_ACCESS_TOKEN_TTL_SECONDS` for testing.
9. Call `POST /auth/refresh` with the CSRF token and confirm a new access cookie is issued.
10. Submit `POST /auth/logout` and confirm cookies are cleared and the refresh session is revoked.

## Curl / Postman Examples
Use a cookie jar so the secure cookies are preserved.

### Fetch profile
```bash
curl -k -H "Accept: application/json" \
  --cookie cookie.txt \
  https://localhost:8080/profile?format=json
```

### Refresh session
First read the `csrf_token` cookie from the browser or cookie jar.

```bash
curl -k -X POST https://localhost:8080/auth/refresh \
  -H "Accept: application/json" \
  -H "X-CSRF-Token: <csrf_token_value>" \
  --cookie cookie.txt \
  --cookie-jar cookie.txt
```

### Logout
```bash
curl -k -X POST https://localhost:8080/auth/logout \
  -H "Accept: application/json" \
  -H "X-CSRF-Token: <csrf_token_value>" \
  --cookie cookie.txt \
  --cookie-jar cookie.txt
```

## Error Cases To Verify
- Invalid access token returns `401`
- Expired access token returns `401` with `TOKEN_EXPIRED`
- Missing or expired refresh token returns `401`
- Invalid CSRF token returns `403`
- Unknown user behind a valid session returns `401`

## Notes
- Google refresh tokens are not always returned on every login. The app still works with its own refresh-token rotation for session continuity.
- For larger deployments, you can still swap the Mongo session store for Redis if you want lower-latency shared sessions.
