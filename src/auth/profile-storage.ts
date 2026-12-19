import { BadRequestException, ServiceUnavailableException, NotFoundException, Logger, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomUUID } from "node:crypto";
import sharp from "sharp";

export const profileObjectPattern = /^profiles\/(?:[1-9]\d{0,18}|[a-f\d]{24})\/[a-f\d-]{36}\.webp$/;
export const MAX_PHOTO_LENGTH = 80000;

export async function normalizeProfilePhoto(value: string): Promise<Buffer> {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || value.length > MAX_PHOTO_LENGTH) throw new BadRequestException("프로필 사진 형식을 확인해 주세요.");
  try {
    const source = sharp(Buffer.from(match[2], "base64"), { limitInputPixels: 16_000_000, failOn: "error" });
    const metadata = await source.metadata();
    if (!["png", "jpeg", "webp"].includes(metadata.format ?? "") || (metadata.pages ?? 1) !== 1)
      throw new Error("Unsupported image");
    return await source.rotate().resize(256, 256, { fit: "cover" }).webp({ quality: 82 }).toBuffer();
  } catch {
    throw new BadRequestException("올바른 PNG, JPG 또는 WebP 사진을 선택해 주세요.");
  }
}

@Injectable()
export class ProfileStorage {
  private readonly logger = new Logger(ProfileStorage.name);
  private credential?: { token: string; expiresAt: number };
  constructor(private readonly config: ConfigService) {}

  url(key?: string): string {
    if (!key || !profileObjectPattern.test(key)) return "";
    const base = (this.config.get<string>("PROFILE_IMAGE_BASE_URL") || "https://api.perabel.xyz").replace(/\/$/, "");
    return base + "/" + key;
  }

  private bucket() {
    const bucket = this.config.get<string>("GCS_PROFILE_BUCKET");
    if (!bucket || !/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(bucket))
      throw new ServiceUnavailableException("프로필 사진 저장소가 아직 설정되지 않았어요.");
    return bucket;
  }

  private async token() {
    if (this.credential && this.credential.expiresAt > Date.now() + 60_000) return this.credential.token;
    // Attached Compute Engine service account. No service account key file.
    const response = await fetch("http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token", {
      headers: { "Metadata-Flavor": "Google" }, signal: AbortSignal.timeout(4000), redirect: "error",
    });
    if (!response.ok) throw new Error("GCE metadata unavailable");
    const result = await response.json() as { access_token?: string; expires_in?: number };
    if (!result.access_token || !result.expires_in) throw new Error("Invalid GCE credentials");
    this.credential = { token: result.access_token, expiresAt: Date.now() + result.expires_in * 1000 };
    return result.access_token;
  }

  private async request(url: string, init: RequestInit = {}) {
    return fetch(url, {
      ...init, headers: { ...init.headers, Authorization: `Bearer ${await this.token()}` },
      signal: AbortSignal.timeout(8000), redirect: "error",
    });
  }

  async upload(userId: string, photo: string) {
    const image = await normalizeProfilePhoto(photo);
    const key = `profiles/${userId}/${randomUUID()}.webp`;
    if (!profileObjectPattern.test(key)) throw new BadRequestException("Invalid account");
    const bucket = this.bucket();
    try {
      const url = new URL(`https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o`);
      url.searchParams.set("uploadType", "media");
      url.searchParams.set("name", key);
      url.searchParams.set("ifGenerationMatch", "0");
      const response = await this.request(url.toString(), { method: "POST", headers: { "Content-Type": "image/webp" }, body: new Uint8Array(image) });
      if (!response.ok) throw new Error(`GCS upload status ${response.status}`);
      return key;
    } catch {
      throw new ServiceUnavailableException("사진을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.");
    }
  }

  private objectUrl(key: string) {
    return `https://storage.googleapis.com/storage/v1/b/${this.bucket()}/o/${encodeURIComponent(key)}`;
  }

  async remove(key?: string) {
    if (!key || !profileObjectPattern.test(key)) return;
    try {
      const response = await this.request(this.objectUrl(key), { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw new Error("GCS delete failed");
    } catch {
      this.logger.warn("Could not remove an obsolete profile image");
    }
  }

  async read(key: string) {
    if (!profileObjectPattern.test(key)) throw new NotFoundException();
    try {
      const response = await this.request(this.objectUrl(key) + "?alt=media");
      if (response.status === 404) throw new NotFoundException();
      if (!response.ok) throw new Error("GCS read failed");
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      throw new ServiceUnavailableException();
    }
  }
}
