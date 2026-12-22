import createMDX from "@next/mdx";
import type { NextConfig } from "next";

const withMDX = createMDX({
  // Turbopack runs in Rust and can't take functions, so plugins are given by name.
  options: { remarkPlugins: ["remark-gfm"], rehypePlugins: ["rehype-slug"] },
});

const config: NextConfig = {
  poweredByHeader: false,
  // The workspace packages have no build of their own, Next compiles their TypeScript.
  transpilePackages: ["@azara/protocol"],
  typedRoutes: true,
};

export default withMDX(config);
