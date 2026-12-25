import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

// https://vite.dev/config/
export default defineConfig({
	plugins: [
		react(),
		VitePWA({
			registerType: "autoUpdate",
			// index.html links the single public manifest. Only cache the built
			// shell and known static assets, never arbitrary visited URLs.
			manifest: false,
			workbox: {
				globPatterns: [
					"assets/**/*.{js,css}", "index.html", "registerSW.js", "manifest.json",
					"fosty-*.png", "fosty.svg", "co_kitty_coalition_logo.avif", "cat-paw-pink.png",
				],
				navigateFallback: "index.html",
				runtimeCaching: [
					{
						urlPattern: ({ url }) => /^\/(rest|auth|storage)\/v1\//.test(url.pathname),
						handler: "NetworkOnly",
						options: { fetchOptions: { cache: "no-store" } },
					},
				],
			},
		}),
	],
});
