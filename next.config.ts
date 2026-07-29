import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The dev badge sits bottom-left, exactly over the text editor's File/Format
  // footer, and swallows clicks meant for it.
  devIndicators: false,
};

export default nextConfig;
