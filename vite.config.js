import { defineConfig } from "vite";
import { createGeocodeMiddleware } from "./server/geocode.js";

const geocode = createGeocodeMiddleware();

export default defineConfig({
  base: "./",
  plugins: [{
    name: "ken-map-geocode",
    configureServer(server) {
      server.middlewares.use(geocode);
    },
    configurePreviewServer(server) {
      server.middlewares.use(geocode);
    },
  }],
  server: {
    proxy: {
      "/valhalla": {
        target: "http://127.0.0.1:8002",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/valhalla/, ""),
      },
    },
  },
});
