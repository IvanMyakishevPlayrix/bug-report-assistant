export function getAsanaAccessToken(): string {
  const token = process.env.ASANA_ACCESS_TOKEN;
  if (!token) {
    throw new Error(
      "Asana token is not configured. Run `npm run setup:local-token` with ASANA_ACCESS_TOKEN available.",
    );
  }

  return token;
}
