import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The dev badge sits bottom-left, exactly over the text editor's File/Format
  // footer, and swallows clicks meant for it.
  devIndicators: false,

  // lib/migrate.ts reads migrations/*.sql from disk at cold start. Nothing
  // imports them, so tracing cannot infer the dependency and the deployed
  // function would come up with an empty migrations directory.
  outputFileTracingIncludes: {
    "/**": ["./migrations/**/*.sql"],
  },
};

export default nextConfig;
