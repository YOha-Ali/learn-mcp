// The three small pages the sign-in flow redirects to. They are plain HTML
// served by the Worker. Their script talks to Better Auth's own endpoints and
// passes along the signed OAuth query (oauth_query) from the page's address,
// so Better Auth can carry on the authorization request after each step.

const STYLE = `
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5; }
  h1 { font-size: 1.4rem; }
  label { display: block; margin-top: 0.8rem; font-weight: 600; }
  input { width: 100%; padding: 0.5rem; box-sizing: border-box; margin-top: 0.2rem; }
  button { margin: 1rem 0.5rem 0 0; padding: 0.5rem 1rem; cursor: pointer; }
  #msg { margin-top: 1rem; color: #b00020; min-height: 1.5rem; }
  ul { padding-left: 1.2rem; }
`;

const COMMON_SCRIPT = `
  var oauthQuery = location.search.slice(1);
  var msg = document.getElementById("msg");
  function fail(e) { msg.textContent = e && e.message ? e.message : "Something went wrong."; }
  async function post(path, body) {
    var payload = Object.assign({}, body);
    if (oauthQuery) payload.oauth_query = oauthQuery;
    var res = await fetch("/api/auth" + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(payload)
    });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(data.message || ("Request failed (" + res.status + ")"));
    return data;
  }
  function follow(data) {
    if (data && typeof data.url === "string") { location.href = data.url; return true; }
    return false;
  }
`;

function page(title: string, body: string, script: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>${STYLE}</style></head>
<body><h1>${title}</h1>${body}<p id="msg" role="alert"></p>
<script>${COMMON_SCRIPT}${script}</script></body></html>`;
}

export const signInPage = () =>
  page(
    "Sign in to Stockroom notes",
    `<label for="name">Name (only to create an account)</label><input id="name" autocomplete="name">
     <label for="email">Email</label><input id="email" type="email" autocomplete="email">
     <label for="password">Password (10 characters or more)</label><input id="password" type="password" autocomplete="current-password">
     <button id="in">Sign in</button><button id="up">Create account</button>`,
    `
  function creds() { return { email: document.getElementById("email").value, password: document.getElementById("password").value }; }
  document.getElementById("in").onclick = async function () {
    try { var d = await post("/sign-in/email", creds()); if (!follow(d)) msg.textContent = "Signed in. You can close this tab."; } catch (e) { fail(e); }
  };
  document.getElementById("up").onclick = async function () {
    try {
      var c = creds(); c.name = document.getElementById("name").value || c.email;
      var d = await post("/sign-up/email", c); if (!follow(d)) msg.textContent = "Account created. You can close this tab.";
    } catch (e) { fail(e); }
  };`,
  );

export const selectCompanyPage = () =>
  page(
    "Choose a company",
    `<p>This connection will act for one company. Choose which.</p><ul id="list"></ul>`,
    `
  async function choose(id) {
    try { await post("/organization/set-active", { organizationId: id }); var d = await post("/oauth2/continue", { postLogin: true }); follow(d); } catch (e) { fail(e); }
  }
  (async function () {
    try {
      var res = await fetch("/api/auth/organization/list", { credentials: "same-origin" });
      var orgs = await res.json();
      if (!Array.isArray(orgs) || orgs.length === 0) { msg.textContent = "You do not belong to a company yet."; return; }
      if (orgs.length === 1) { choose(orgs[0].id); return; }
      orgs.forEach(function (o) {
        var li = document.createElement("li"); var b = document.createElement("button");
        b.textContent = o.name; b.onclick = function () { choose(o.id); }; li.appendChild(b); document.getElementById("list").appendChild(li);
      });
    } catch (e) { fail(e); }
  })();`,
  );

export const consentPage = () =>
  page(
    "Allow this app to connect?",
    `<p>App: <strong id="app"></strong></p><p>Wants access to your notes in the company you chose, as you.</p>
     <p>Permissions: <span id="scope"></span></p><p>Server: <span id="resource"></span></p>
     <button id="yes">Allow</button><button id="no">Deny</button>`,
    `
  var params = new URLSearchParams(location.search);
  var clientId = params.get("client_id") || "";
  var host = clientId;
  try { host = new URL(clientId).host; } catch (e) {}
  document.getElementById("app").textContent = host;
  document.getElementById("scope").textContent = params.get("scope") || "basic sign-in";
  document.getElementById("resource").textContent = params.get("resource") || "";
  async function answer(accept) {
    try { var d = await post("/oauth2/consent", { accept: accept }); follow(d); } catch (e) { fail(e); }
  }
  document.getElementById("yes").onclick = function () { answer(true); };
  document.getElementById("no").onclick = function () { answer(false); };`,
  );

export const acceptInvitationPage = () =>
  page(
    "Accept an invitation",
    `<p>Sign in (or create an account) with the email address that was invited, then accept.</p>
     <label for="name">Name (only to create an account)</label><input id="name" autocomplete="name">
     <label for="email">Email</label><input id="email" type="email" autocomplete="email">
     <label for="password">Password (10 characters or more)</label><input id="password" type="password" autocomplete="current-password">
     <button id="in">Sign in</button><button id="up">Create account</button><button id="accept">Accept invitation</button>`,
    `
  var id = new URLSearchParams(location.search).get("id") || "";
  function creds() { return { email: document.getElementById("email").value, password: document.getElementById("password").value }; }
  async function call(path, body) {
    var res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin", body: JSON.stringify(body) });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(data.message || ("Request failed (" + res.status + ")"));
    return data;
  }
  document.getElementById("in").onclick = async function () {
    try { await call("/api/auth/sign-in/email", creds()); msg.textContent = "Signed in. Now press Accept invitation."; } catch (e) { fail(e); }
  };
  document.getElementById("up").onclick = async function () {
    try { var c = creds(); c.name = document.getElementById("name").value || c.email; await call("/api/auth/sign-up/email", c); msg.textContent = "Account created. Now press Accept invitation."; } catch (e) { fail(e); }
  };
  document.getElementById("accept").onclick = async function () {
    try { var d = await call("/accept-invitation", { id: id }); msg.textContent = d.message; } catch (e) { fail(e); }
  };`,
  );
