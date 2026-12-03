import { AUTH_CAPTCHA_HEADER } from "@sokosumi/utils";
import { beforeEach, vi } from "vitest";

import type {
  AuthCaptcha,
  AuthCaptchaEntry,
  CaptchaFetchOptions,
  UseAuthCaptchaOptions,
} from "@/components/auth-captcha";

export const requestCaptchaMock =
  vi.fn<() => Promise<CaptchaFetchOptions | null>>();
export const captchaErrorMessageMock = vi.fn<AuthCaptcha["getErrorMessage"]>();
export const activateCaptchaMock = vi.fn<AuthCaptcha["activate"]>();
export const useAuthCaptchaOptionsMock =
  vi.fn<(options: UseAuthCaptchaOptions | undefined) => void>();

export const captchaFetchOptions: CaptchaFetchOptions = {
  headers: { [AUTH_CAPTCHA_HEADER]: "verified-token" },
};

/** What Core's email status answer carries for the code sent next. */
export const CAPTCHA_PASS = "pass_from-email-status";
export const captchaPassFetchOptions: CaptchaFetchOptions = {
  headers: { [AUTH_CAPTCHA_HEADER]: CAPTCHA_PASS },
};

export function useAuthCaptcha(
  _entry: AuthCaptchaEntry,
  options?: UseAuthCaptchaOptions,
): AuthCaptcha {
  useAuthCaptchaOptionsMock(options);
  return {
    widget: null,
    activate: activateCaptchaMock,
    async runWithCaptcha(action) {
      const options = await requestCaptchaMock();
      return options ? action(options) : null;
    },
    getErrorMessage: captchaErrorMessageMock,
  };
}

beforeEach(() => {
  requestCaptchaMock.mockReset().mockResolvedValue(captchaFetchOptions);
  captchaErrorMessageMock
    .mockReset()
    .mockImplementation((_error, fallback) => fallback);
  activateCaptchaMock.mockReset();
  useAuthCaptchaOptionsMock.mockReset();
});
