import type { MetadataRoute } from "next";

/** Manifest pra instalar o CRM na tela inicial do celular. No iPhone, o
 * aviso push só funciona com o CRM instalado assim (Safari exige). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "CRM No Limits",
    short_name: "CRM",
    start_url: "/dashboard",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#171717",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
