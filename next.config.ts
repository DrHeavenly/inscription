import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["node:sqlite"],
  // The dev badge sits bottom-left, exactly over the composer's File/Settings
  // footer, and swallows clicks meant for it.
  devIndicators: false,
};

export default nextConfig;
