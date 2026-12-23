export async function login(page, email, password) {
  await page.goto("/#/login");
  await page.fill('input[type="email"], input[name="email"]', email);
  await page.fill('input[type="password"], input[name="password"]', password);
  await page.click('button[type="submit"]');
  await page.waitForLoadState("networkidle");
}

export async function apiRequest(request, method, path, cookie, body) {
  return request.fetch(path, {
    method,
    headers: { Cookie: cookie },
    data: body,
  });
}