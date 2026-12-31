/* Small data client for apps on the free HSW365 helper (hsw365-chat): accounts, tables and files.
 * var db = HSWDB("https://hsw365-chat.onrender.com/<app>", "session-key"); every call resolves to { data, error }. */
(function () {
  "use strict";
  window.HSWDB = function (API, SKEY) {
    var session = null;
    try { session = JSON.parse(localStorage.getItem(SKEY) || "null"); } catch (e) { /* storage blocked */ }
    function keep(s) { session = s; try { if (s) localStorage.setItem(SKEY, JSON.stringify(s)); else localStorage.removeItem(SKEY); } catch (e) { /* storage blocked */ } }
    var wait = function (ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); };
    // The free helper sleeps when idle: a call that can't connect is tried again for about a minute while it wakes up.
    async function call(path, init) {
      for (var i = 0; ; i++) {
        try {
          var o = Object.assign({}, init); o.headers = Object.assign({}, init.headers);
          if (session) o.headers.Authorization = "Bearer " + session.access_token;
          var r = await fetch(API + path, o); if (r.status >= 502 && r.status <= 504) throw new Error("waking");
          return await r.json();
        } catch (e) { if (i >= 7) return { error: { message: "Connection problem. Check your internet and try again." } }; await wait(Math.min(1500 * (i + 1), 10000)); }
      }
    }
    var post = function (path, body) { return call(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); };
    var out = function (r) { return { data: r.data === undefined ? null : r.data, error: r.error || null, count: r.count == null ? null : r.count }; };

    function Q(t) { this.q = { table: t, op: "select", select: "*", filters: [], order: [] }; }
    Q.prototype = {
      select: function (c, o) { if (this.q.op === "select") { this.q.select = c || "*"; if (o && o.head) this.q.head = true; } else this.q.returning = c || "*"; return this; },
      insert: function (v) { this.q.op = "insert"; this.q.values = v; return this; },
      update: function (v) { this.q.op = "update"; this.q.values = v; return this; },
      delete: function () { this.q.op = "delete"; return this; },
      or: function (s) { this.q.filters.push(["or", "", s]); return this; },
      not: function (c, op, v) { this.q.filters.push(["not", c, [op, v]]); return this; },
      order: function (c, o) { this.q.order.push([c, !(o && o.ascending === false)]); return this; },
      range: function (a, b) { this.q.range = [a, b]; return this; },
      limit: function (n) { this.q.limit = n; return this; },
      single: function () { this.q.single = "one"; return this; },
      maybeSingle: function () { this.q.single = "maybe"; return this; },
      then: function (ok, no) { return post("/q", this.q).then(out).then(ok, no); }
    };
    ["eq", "neq", "in", "is", "ilike", "gt", "gte", "lt", "lte"].forEach(function (op) { Q.prototype[op] = function (c, v) { this.q.filters.push([op, c, v]); return this; }; });

    async function enter(body) { var r = await post("/auth", body); if (r.error) return { data: {}, error: r.error }; keep(r.session); return { data: { user: session.user, session: session }, error: null }; }
    return {
      from: function (t) { return new Q(t); },
      rpc: function (fn, args) { return post("/rpc", { fn: fn, args: args || {} }).then(out); },
      auth: {
        getSession: async function () {
          if (session && !session.ok) { var r = await post("/auth", { a: "user", token: session.access_token }); if (r.error && r.error.status === 401) keep(null); else if (session && !r.error) Object.defineProperty(session, "ok", { value: true }); }
          return { data: { session: session }, error: null };
        },
        signUp: function (b) { return enter({ a: "signup", email: b.email, password: b.password, meta: b.meta }); },
        signInWithPassword: function (b) { return enter({ a: "login", email: b.email, password: b.password }); },
        ownerSignIn: function (t) { return enter({ a: "owner", owner: t }); },
        resetPasswordForEmail: function (e) { return post("/auth", { a: "forgot", email: e }).then(out); },
        resetPassword: function (code, pw) { return enter({ a: "reset", code: code, password: pw }); },
        signOut: async function () { keep(null); return { error: null }; }
      },
      storage: { from: function () { return {
        upload: async function (p, blob, o) { var r = await call("/file/" + p, { method: "PUT", headers: { "Content-Type": (o && o.contentType) || blob.type }, body: blob }); return { data: r.error ? null : { path: p }, error: r.error || null }; },
        remove: function (paths) { return post("/rm", { paths: paths }).then(out); },
        getPublicUrl: function (p) { return { data: { publicUrl: API + "/file/" + p } }; }
      }; } }
    };
  };
})();
