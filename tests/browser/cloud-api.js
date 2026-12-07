export function emptyBackup() {
  return {
    format: "diveatlas-backup", version: 1, appVersion: "1.1.0",
    createdAt: "2026-01-01T00:00:00.000Z",
    data: { dives: [], profiles: [], mappings: [], imports: [], settings: [] },
  };
}

export async function mockCloud(page) {
  const state = {
    session: { status: "approved", user: { id: "test-account", name: "Test Diver" }, csrfToken: "test-csrf" },
    backup: emptyBackup(), revision: "0", conflict: false, offline: false, writes: 0,
    users: [{ id: "owner", name: "Owner", status: "owner" }, { id: "invited", name: "Invited Diver", status: "approved" }],
  };
  await page.route("**/api/**", async (route) => {
    if (state.offline) return route.abort("internetdisconnected");
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let payload;
    let status = 200;
    if (path === "/api/session") payload = state.session;
    else if (path === "/api/auth/logout") {
      state.session = { status: "unauthenticated", user: null, csrfToken: null };
      payload = { status: "unauthenticated" };
    } else if (path === "/api/access/redeem") {
      state.session.status = "approved";
      payload = { status: "approved" };
    } else if (path === "/api/admin/access") {
      if (request.method() === "POST") {
        const change = request.postDataJSON();
        state.users.find((user) => user.id === change.userId).status = change.status;
      }
      payload = { users: state.users, invitations: [] };
    }
    else if (path === "/api/admin/invitations") payload = { token: "owner-token", expiresAt: "2027-01-01" };
    else if (path === "/api/library") {
      if (!["approved", "owner"].includes(state.session.status)) {
        status = 403;
        payload = { error: { message: "Invitation required" } };
      } else if (request.method() === "PUT") {
        state.writes += 1;
        if (state.conflict || request.headers()["if-match"] !== state.revision) {
          status = 412;
          payload = { error: { message: "Revision changed" } };
        } else if (request.headers()["x-csrf-token"] !== state.session.csrfToken) {
          status = 403;
          payload = { error: { message: "Invalid CSRF" } };
        } else {
          state.backup = request.postDataJSON().backup;
          state.revision = String(Number(state.revision) + 1);
          payload = { revision: state.revision };
        }
      } else payload = { backup: state.backup, revision: state.revision };
    } else {
      status = 404;
      payload = { error: { message: "Not found" } };
    }
    await route.fulfill({ status, contentType: "application/json", headers: { "Cache-Control": "no-store" }, body: JSON.stringify(payload) });
  });
  return state;
}
