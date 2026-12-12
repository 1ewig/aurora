import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["__tests__/**/*.test.ts"],
    exclude: ["node_modules", ".next"],
    coverage: {
      provider: "istanbul",
      include: [
        "src/app/api/**",
        "src/utils/**",
        "src/stores/**",
        "src/lib/**",
      ],
      exclude: ["src/app/api/auth/**", "**/__tests__/**"],
      reporter: ["text", "html"],
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      /*
       * `server-only` throws unless it is resolved with the `react-server`
       * condition. Vitest does not set that condition, so point the import at
       * the package's no-op build; the modules that use it are still exercised
       * through their mocked dependencies.
       */
      "server-only": path.resolve(__dirname, "node_modules/server-only/empty.js"),
    },
  },
});
