import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { ProfileStorage, normalizeProfilePhoto } from "../dist/auth/profile-storage.js";

const config = { get: key => ({ GCS_PROFILE_BUCKET: "test-private-profile-bucket", PROFILE_IMAGE_BASE_URL: "https://cdn.perabel.net" }[key]) };
const userId = "123456789012345678";
const png = async () => `data:image/png;base64,${(await sharp({ create: { width: 320, height: 180, channels: 3, background: "#293d35" } }).png().toBuffer()).toString("base64")}`;

test("profile photos are decoded, cropped, re-encoded to 256px WebP and malformed images rejected", async () => {
  const bytes = await normalizeProfilePhoto(await png());
  const metadata = await sharp(bytes).metadata();
  assert.equal(metadata.format, "webp");
  assert.equal(metadata.width, 256);
  assert.equal(metadata.height, 256);
  await assert.rejects(normalizeProfilePhoto("data:image/png;base64,invalid"));
  await assert.rejects(normalizeProfilePhoto("https://example.com/image.png"));
  await assert.rejects(normalizeProfilePhoto("data:image/svg+xml;base64,PHN2Zz4="));
});

test("private GCS images use VM credentials and unique account-bound keys", async t => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, init });
    if (url.startsWith("http://169.254.169.254/")) return Response.json({ access_token: "mock", expires_in: 3600 });
    if (init.method === "POST") return Response.json({});
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    return new Response(new Uint8Array([1, 2, 3]));
  });
  const storage = new ProfileStorage(config);
  const key = await storage.upload(userId, await png());
  assert.match(key, new RegExp(`^profiles/${userId}/[a-f0-9-]+\\.webp$`));
  assert.equal(storage.url(key), "https://cdn.perabel.net/" + key);
  const upload = requests[1];
  const request = new URL(upload.url);
  assert.equal(request.searchParams.get("name"), key);
  assert.equal(request.searchParams.get("ifGenerationMatch"), "0");
  assert.equal(upload.init.headers.Authorization, "Bearer mock");
  assert.equal((await sharp(upload.init.body).metadata()).format, "webp");
  assert.deepEqual(await storage.read(key), Buffer.from([1, 2, 3]));
  await storage.remove(key);
  assert.equal(requests[3].init.method, "DELETE");
  await assert.rejects(storage.read("private/secrets.txt"));
  assert.equal(requests.length, 4);
});
