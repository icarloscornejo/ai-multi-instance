import path from "node:path";
import express, { type Express } from "express";

// Vite puts a content hash in every file name under assets/, so those never change and a reload
// does not need to ask again. Everything else, index.html first, keeps being revalidated.
export function serveWebDist(app: Express, distPath: string): void {
  app.use("/assets", express.static(path.join(distPath, "assets"), { immutable: true, maxAge: "1y" }));
  app.use(express.static(distPath));
}
