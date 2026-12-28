import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Development only: the default bottom-left badge covers the signed-in
  // user in the app's sidebar footer. Bottom-right covers Account on phones.
  devIndicators: false,
  experimental: {
    turbopackLazyDynamicImports: true,
    agentUpgrade: "security",
    // Presenter selfie uploads send base64 JPEG up to Core's 3 MB (~4.2 MB base64) cap.
    serverActions: { bodySizeLimit: "5mb" },
  },
};

export default nextConfig;
