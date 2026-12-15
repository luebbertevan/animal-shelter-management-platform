import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

// https://vite.dev/config/
export default defineConfig({
	plugins: [
		react(),
		VitePWA({
			registerType: "autoUpdate",
			includeAssets: [
				"favicon.ico",
				"favicon.png",
				"vite.svg",
				"cat-paw-pink.png",
			],
			// Manifest is read from public/manifest.json automatically
			workbox: {
				globPatterns: ["**/*.{js,css,html,ico,png,svg}"],
				runtimeCaching: [
					{
						// Authenticated responses must never fall back to a previous session.
						urlPattern: ({ url }) => url.pathname.startsWith("/rest/v1/"),
						handler: "NetworkOnly",
						options: { fetchOptions: { cache: "no-store" } },
					},
					{
						// Navigation requests (HTML pages) - CacheFirst for iOS Safari offline support
						// iOS Safari tries to fetch HTML before service worker can intercept
						// CacheFirst ensures HTML is served from precache/cache immediately
						urlPattern: ({ request }) =>
							request.mode === "navigate",
						handler: "CacheFirst",
						options: {
							cacheName: "pages",
							expiration: {
								maxEntries: 10,
								maxAgeSeconds: 60 * 60 * 24, // 24 hours
							},
						},
					},
					{
						// Cache static assets (JS, CSS, images) and fall back to cache while updating in background
						urlPattern: ({ request, sameOrigin }) =>
							sameOrigin && [
								"style",
								"script",
								"worker",
								"font",
								"image",
							].includes(request.destination),
						handler: "StaleWhileRevalidate",
						options: {
							cacheName: "static-resources",
							expiration: {
								maxEntries: 60,
								maxAgeSeconds: 60 * 60 * 24, // 24 hours
							},
						},
					},
				],
			},
		}),
	],
});
