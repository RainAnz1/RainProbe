import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { verifyGenericSignature } from "../src/generic.js";
import { verifyGrafanaSignature } from "../src/grafana.js";
import { verifySentrySignature } from "../src/sentry.js";
import { verifyServerSslSignature } from "../src/server-ssl.js";
import { RequestError, verifyBearerToken } from "../src/signature.js";

const NOW = 1_700_000_000;
const CURRENT = "rotation-current-secret-at-least-32-bytes";
const PREVIOUS = "rotation-previous-secret-at-least-32-bytes";
const SECRETS = [CURRENT, PREVIOUS] as const;

function expectUnauthorized(task: () => unknown): void {
  assert.throws(task, (error) => error instanceof RequestError && error.status === 401);
}

test("server-ssl 和通用 HMAC 在轮换期接受当前及上一把密钥", () => {
  const rawBody = JSON.stringify({ title: "rotation", body: "test", ts: NOW });
  for (const secret of SECRETS) {
    const serverSignature = createHmac("sha256", secret)
      .update(`${NOW}.${rawBody}`)
      .digest("hex");
    assert.equal(verifyServerSslSignature(rawBody, {
      "x-server-ssl-timestamp": String(NOW),
      "x-server-ssl-signature": `sha256=${serverSignature}`,
    }, SECRETS, 300, NOW), NOW);

    const genericSignature = createHmac("sha256", secret)
      .update(`${NOW}.${rawBody}`)
      .digest("hex");
    assert.equal(verifyGenericSignature(rawBody, {
      "x-alert-timestamp": String(NOW),
      "x-alert-signature": `sha256=${genericSignature}`,
    }, SECRETS, 300, NOW), NOW);
  }

  const invalid = createHmac("sha256", "rotation-invalid-secret-at-least-32-bytes")
    .update(`${NOW}.${rawBody}`)
    .digest("hex");
  expectUnauthorized(() => verifyServerSslSignature(rawBody, {
    "x-server-ssl-timestamp": String(NOW),
    "x-server-ssl-signature": `sha256=${invalid}`,
  }, SECRETS, 300, NOW));

  const removedPrevious = createHmac("sha256", PREVIOUS)
    .update(`${NOW}.${rawBody}`)
    .digest("hex");
  expectUnauthorized(() => verifyServerSslSignature(rawBody, {
    "x-server-ssl-timestamp": String(NOW),
    "x-server-ssl-signature": `sha256=${removedPrevious}`,
  }, CURRENT, 300, NOW));
});

test("Alertmanager Bearer Token 在轮换期接受当前及上一把密钥", () => {
  for (const secret of SECRETS) {
    assert.doesNotThrow(() => verifyBearerToken({ authorization: `Bearer ${secret}` }, SECRETS));
  }
  expectUnauthorized(() => verifyBearerToken({
    authorization: "Bearer rotation-invalid-secret-at-least-32-bytes",
  }, SECRETS));
  expectUnauthorized(() => verifyBearerToken({ authorization: `Bearer ${PREVIOUS}` }, CURRENT));
});

test("Grafana HMAC 在轮换期接受当前及上一把密钥", () => {
  const rawBody = JSON.stringify({ status: "firing" });
  for (const secret of SECRETS) {
    const signature = createHmac("sha256", secret)
      .update(`${NOW}:${rawBody}`)
      .digest("hex");
    assert.equal(verifyGrafanaSignature(rawBody, {
      "x-grafana-alerting-signature-timestamp": String(NOW),
      "x-grafana-alerting-signature": signature,
    }, SECRETS, 300, NOW), NOW);
  }
});

test("Sentry HMAC 在轮换期接受当前及上一把密钥", () => {
  const rawBody = JSON.stringify({ action: "triggered" });
  for (const secret of SECRETS) {
    const signature = createHmac("sha256", secret).update(rawBody).digest("hex");
    assert.equal(verifySentrySignature(rawBody, {
      "sentry-hook-signature": signature,
      "sentry-hook-resource": "issue",
    }, SECRETS), "issue");
  }
});
