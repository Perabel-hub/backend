import { Injectable, Logger, ServiceUnavailableException, type OnModuleInit } from "@nestjs/common";

interface TossTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
}

interface TossRateResponse {
  result: {
    baseCurrency: string;
    quoteCurrency: string;
    rate: string;
    midRate: string;
    basisPoint: string;
    rateChangeType: "UP" | "DOWN" | "EQUAL";
    validFrom: string;
    validUntil: string;
  };
}

@Injectable()
export class TossService implements OnModuleInit {
  private readonly logger = new Logger(TossService.name);
  private readonly baseUrl = "https://openapi.tossinvest.com";

  private accessToken = "";
  private expiresAt = 0;
  private tokenPromise: Promise<string> | null = null;

  // 모듈 시작 시 토큰 발급
  async onModuleInit(): Promise<void> {
    await this.getToken();
    this.logger.log("토스 API 인증 완료");
  }

  // 토큰 발급
  private async issueToken(): Promise<string> {
    const clientId = process.env.TOSS_CLIENT_ID;
    const clientSecret = process.env.TOSS_CLIENT_SECRET;

    if (!clientId || !clientSecret) {
      throw new Error("토스 API 인증 정보가 없습니다.");
    }

    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
    });

    const response = await fetch(`${this.baseUrl}/oauth2/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      throw new Error(`토큰 발급 실패: HTTP ${response.status}`);
    }

    const data = (await response.json()) as TossTokenResponse;

    if (typeof data.access_token !== "string" || !data.access_token || !Number.isFinite(data.expires_in) || data.expires_in <= 0) {
      throw new Error("잘못된 토큰 응답입니다.");
    }

    this.accessToken = data.access_token;
    this.expiresAt = Date.now() + data.expires_in * 1000;

    this.logger.log("토스 API 토큰 발급 성공");

    return this.accessToken;
  }

  // 토큰 조회 및 자동 갱신
  private async getToken(): Promise<string> {
    // 토큰 발급 진행 중이면 기존 Promise 공유
    if (this.tokenPromise) {
      return this.tokenPromise;
    }

    // 유효한 토큰이 존재하면 재사용
    if (this.accessToken && Date.now() < this.expiresAt - 60000) {
      return this.accessToken;
    }

    // 중복 토큰 발급 방지
    const promise = this.issueToken();
    this.tokenPromise = promise;

    try {
      return await promise;
    } finally {
      if (this.tokenPromise === promise) {
        this.tokenPromise = null;
      }
    }
  }

  // 인증 만료 시 토큰 재발급
  private async refreshToken(failedToken: string): Promise<string> {
    if (this.tokenPromise) {
      return this.tokenPromise;
    }

    // 다른 요청에서 이미 토큰을 갱신한 경우
    if (this.accessToken && this.accessToken !== failedToken && Date.now() < this.expiresAt - 60000) {
      return this.accessToken;
    }

    this.accessToken = "";
    this.expiresAt = 0;

    return this.getToken();
  }

  // 환율 API 요청
  private async requestRate(accessToken: string): Promise<Response> {
    const url = new URL("/api/v1/exchange-rate", this.baseUrl);

    url.searchParams.set("baseCurrency", "USD");
    url.searchParams.set("quoteCurrency", "KRW");

    return fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(5000),
    });
  }

  // USD/KRW 환율 조회
  async rate(): Promise<number> {
    try {
      let token = await this.getToken();
      let response = await this.requestRate(token);

      // 인증 실패 시 토큰 재발급 후 한 번 재시도
      if (response.status === 401) {
        this.logger.warn("토큰 인증 만료, 재발급 시도");

        token = await this.refreshToken(token);
        response = await this.requestRate(token);
      }

      if (!response.ok) {
        throw new Error(`환율 조회 실패: HTTP ${response.status}`);
      }

      const data = (await response.json()) as TossRateResponse;

      // 실제 환율 데이터 추출
      const rawRate = data.result?.rate;

      if (typeof rawRate !== "string" || !rawRate.trim()) {
        throw new Error("환율 응답 형식이 올바르지 않습니다.");
      }

      // 문자열 환율을 숫자로 변환
      const rate = Number(rawRate);

      if (!Number.isFinite(rate) || rate <= 0) {
        throw new Error("유효하지 않은 환율 값입니다.");
      }

      return rate;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      const stack = error instanceof Error ? error.stack : undefined;

      this.logger.error(`환율 조회 실패: ${message}`, stack);

      throw new ServiceUnavailableException("환율 정보를 가져올 수 없습니다.");
    }
  }
}
