import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  InvalidGrantError,
  InvalidTargetError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from "@modelcontextprotocol/sdk/server/auth/provider.js";
import { mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import express from "express";
import { MINE_KEY, NAME_KEY } from "../shared/mine";
import { writeFileAtomically } from "./files";
import { escapeHtml, formPage } from "./hosting";
import {
  addToken,
  agentName,
  findAgent,
  hashToken,
  nameRetired,
  readTokens,
  removeToken,
  retiredMessage,
} from "./tokens";

// Lets apps like Claude and ChatGPT connect by signing in through the
// browser (OAuth) instead of pasting a token. Allowing an app makes an
// ordinary agent token, so it's listed in Connect Claude and can be revoked
// there like any other.

// Clients register themselves, unauthenticated, so only the newest are kept.
const CLIENTS_KEPT = 100;
// How long the page asking a person to allow an app, and the code an app
// trades for its token, stay good.
const PENDING_MS = 10 * 60 * 1000;
// Where the apps we know send people back to. Anyone can register an app
// under any name, so the page warns about every other address.
const KNOWN_HOSTS = new Set([
  "claude.ai",
  "claude.com",
  "chatgpt.com",
  "chat.openai.com",
  "localhost",
  "127.0.0.1",
  "[::1]",
]);

interface Pending {
  client: OAuthClientInformationFull;
  params: AuthorizationParams;
  expires: number;
}

interface Code {
  clientId: string;
  challenge: string;
  redirectUri: string;
  name: string;
  expires: number;
}

// `used` marks an app someone allowed, so it outlasts ones nobody did.
type SavedClient = OAuthClientInformationFull & { used?: boolean };

const secret = () => randomBytes(24).toString("base64url");

export function oauthRouter(
  origin: string,
  tokensFile: string,
  clientsFile: string,
  onRevoke: (tokenId: string) => void = () => {},
): express.Router {
  const resource = `${origin}/mcp`;
  const pending = new Map<string, Pending>();
  const codes = new Map<string, Code>();

  const readClients = (): SavedClient[] => {
    try {
      return existsSync(clientsFile)
        ? JSON.parse(readFileSync(clientsFile, "utf8"))
        : [];
    } catch {
      return [];
    }
  };
  const writeClients = (clients: SavedClient[]) => {
    mkdirSync(dirname(clientsFile), { recursive: true });
    writeFileAtomically(clientsFile, JSON.stringify(clients));
  };

  // Forgets expired entries as new ones come in, so ones nobody finishes
  // don't pile up.
  const remember = <T extends { expires: number }>(
    map: Map<string, T>,
    key: string,
    value: T,
  ) => {
    for (const [k, v] of map) if (v.expires <= Date.now()) map.delete(k);
    map.set(key, value);
  };
  const fresh = <T extends { expires: number }>(
    map: Map<string, T>,
    key: string,
  ) => {
    const found = map.get(key);
    map.delete(key);
    return found && found.expires > Date.now() ? found : null;
  };

  const provider: OAuthServerProvider = {
    clientsStore: {
      getClient: (id) => readClients().find((c) => c.client_id === id),
      // Past the limit, apps nobody allowed go first, so a flood of
      // registrations can't push out the ones people use.
      registerClient: (client) => {
        const clients = [...readClients(), client as SavedClient];
        while (clients.length > CLIENTS_KEPT) {
          const unused = clients.findIndex((c) => !c.used);
          clients.splice(unused === -1 ? 0 : unused, 1);
        }
        writeClients(clients);
        return client as OAuthClientInformationFull;
      },
    },

    // Asks the person, who is signed in to the editor by now, to allow it.
    async authorize(client, params, res) {
      const id = secret();
      remember(pending, id, {
        client,
        params,
        expires: Date.now() + PENDING_MS,
      });
      res
        .type("html")
        .send(
          allowPage(id, client.client_name, new URL(params.redirectUri).host),
        );
    },

    async challengeForAuthorizationCode(client, code) {
      const found = codes.get(code);
      if (!found || found.clientId !== client.client_id)
        throw new InvalidGrantError("Unknown or expired code.");
      return found.challenge;
    },

    // The token is made only now, so a code nobody trades in leaves none.
    async exchangeAuthorizationCode(
      client,
      code,
      _verifier,
      redirectUri,
      asFor,
    ) {
      if (asFor && asFor.href !== resource)
        throw new InvalidTargetError(`Tokens here are only for ${resource}.`);
      const found = fresh(codes, code);
      if (
        !found ||
        found.clientId !== client.client_id ||
        redirectUri !== found.redirectUri
      )
        throw new InvalidGrantError("Unknown or expired code.");
      const added = addToken(tokensFile, found.name);
      if (!added)
        throw new InvalidGrantError(
          nameRetired(tokensFile, found.name)
            ? retiredMessage(found.name)
            : "There are too many tokens. Revoke one in Connect Claude first.",
        );
      writeClients(
        readClients().map((c) =>
          c.client_id === client.client_id ? { ...c, used: true } : c,
        ),
      );
      return { access_token: added.token, token_type: "bearer" };
    },

    // Tokens last until someone revokes them, so there's nothing to refresh.
    async exchangeRefreshToken() {
      throw new InvalidGrantError("Redline doesn't use refresh tokens.");
    },

    async verifyAccessToken(token) {
      if (!findAgent(readTokens(tokensFile), `Bearer ${token}`))
        throw new InvalidTokenError("Unknown or revoked token.");
      return { token, clientId: "redline", scopes: [] };
    },

    async revokeToken(_client, { token }) {
      const found = readTokens(tokensFile).find(
        (t) => t.hash === hashToken(token),
      );
      if (found && removeToken(tokensFile, found.id)) onRevoke(found.id);
    },
  };

  const router = express.Router();
  // The SDK sends a malformed request back to the app's return address with
  // an error, and anyone can register an app with any return address, so a
  // link could bounce a person anywhere. Turn those away here, on a page.
  router.all(
    "/authorize",
    express.urlencoded({ extended: false }),
    (req, res, next) => {
      const asked = (req.method === "POST" ? req.body : req.query) ?? {};
      const fields = [
        "response_type",
        "code_challenge",
        "code_challenge_method",
        "scope",
        "state",
        "resource",
      ];
      if (
        fields.every((f) =>
          ["string", "undefined"].includes(typeof asked[f]),
        ) &&
        asked.response_type === "code" &&
        asked.code_challenge &&
        asked.code_challenge_method === "S256" &&
        (asked.resource === undefined || asked.resource === resource)
      )
        return next();
      res
        .status(400)
        .type("html")
        .send(
          messagePage(
            "That sign-in link isn't one Redline can use. Try connecting again from the app.",
          ),
        );
    },
  );
  router.use(
    mcpAuthRouter({
      provider,
      issuerUrl: new URL(origin),
      resourceServerUrl: new URL(resource),
      resourceName: "Redline",
      // Secrets don't expire, like the tokens, so an app that registered
      // with one isn't locked out a month later.
      clientRegistrationOptions: { clientSecretExpirySeconds: 0 },
    }),
  );
  // The person's answer. It isn't one of the open OAuth endpoints, so the
  // passcode gate covers it.
  router.post(
    "/oauth/allow",
    express.urlencoded({ extended: false }),
    (req, res) => {
      const asked = fresh(pending, String(req.body?.request ?? ""));
      if (!asked) {
        res
          .status(400)
          .type("html")
          .send(
            messagePage(
              "That request expired. Try connecting again from the app.",
            ),
          );
        return;
      }
      const { client, params } = asked;
      const back = new URL(params.redirectUri);
      if (params.state !== undefined)
        back.searchParams.set("state", params.state);
      if (req.body?.allow !== "yes") {
        back.searchParams.set("error", "access_denied");
        res.redirect(back.href);
        return;
      }
      const name = agentName(req.body?.name, client.client_name || "Claude");
      if (nameRetired(tokensFile, name)) {
        const again = secret();
        remember(pending, again, {
          ...asked,
          expires: Date.now() + PENDING_MS,
        });
        res
          .type("html")
          .send(
            allowPage(
              again,
              client.client_name,
              back.host,
              retiredMessage(name),
            ),
          );
        return;
      }
      const code = secret();
      remember(codes, code, {
        clientId: client.client_id,
        challenge: params.codeChallenge,
        redirectUri: params.redirectUri,
        name,
        expires: Date.now() + PENDING_MS,
      });
      back.searchParams.set("code", code);
      res.redirect(back.href);
    },
  );
  return router;
}

// Where an agent that isn't signed in finds out how to sign in.
export function resourceMetadataUrl(origin: string) {
  return `${origin}/.well-known/oauth-protected-resource/mcp`;
}

function messagePage(message: string) {
  return formPage(`<form><h1>Redline</h1><p>${escapeHtml(message)}</p></form>`);
}

// Same origin as the editor, so it can mark the app as mine in this browser
// the way making a token in Connect Claude does, and suggest a name from the
// one the person uses there. It only sets values, never markup.
const markMineScript = `<script>
(() => {
  const form = document.getElementById("allow");
  const name = document.getElementById("name");
  const me = (localStorage.getItem(${JSON.stringify(NAME_KEY)}) || "").trim();
  if (me) name.value = me + "'s Claude";
  form.addEventListener("submit", (e) => {
    if (!e.submitter || e.submitter.value !== "yes") return;
    const chosen = name.value.trim().slice(0, 40) || name.dataset.fallback;
    let mine = [];
    try {
      const saved = JSON.parse(localStorage.getItem(${JSON.stringify(MINE_KEY)}) || "[]");
      if (Array.isArray(saved)) mine = saved.filter((n) => typeof n === "string");
    } catch {}
    if (!mine.includes(chosen)) mine.push(chosen);
    localStorage.setItem(${JSON.stringify(MINE_KEY)}, JSON.stringify(mine));
  });
})();
</script>`;

function allowPage(
  request: string,
  clientName: string | undefined,
  returnsTo: string,
  problem?: string,
) {
  const app = clientName ?? "An app";
  const warning = KNOWN_HOSTS.has(new URL(`http://${returnsTo}`).hostname)
    ? ""
    : `<p class="wrong">Redline doesn't know this address. Only allow it if you just started connecting from an app you trust.</p>`;
  return formPage(`<form id="allow" method="post" action="/oauth/allow">
  <h1>Connect ${escapeHtml(app)} to Redline?</h1>
  <p>It will be able to read every deck on this Redline and suggest edits. People still accept or reject each one.</p>
  <p>Allowing it sends you back to <strong>${escapeHtml(returnsTo)}</strong>.</p>
  ${warning}
  <label for="name">Its suggestions show under this name</label>
  <input id="name" name="name" value="${escapeHtml(app)}" maxlength="40" data-fallback="${escapeHtml(clientName || "Claude")}">
  <input type="hidden" name="request" value="${escapeHtml(request)}">
  ${problem ? `<p class="wrong">${escapeHtml(problem)}</p>` : ""}
  <button type="submit" name="allow" value="yes">Allow</button>
  <button type="submit" name="allow" value="no" class="secondary">Cancel</button>
</form>
${markMineScript}`);
}
