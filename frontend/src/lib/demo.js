/**
 * Public demo accounts, shown on the landing and sign-in pages so visitors can
 * try the app without registering. They are created by
 * services/user-service/scripts/seed-demo-users.js — keep the two in sync.
 *
 * Set VITE_DEMO_ENABLED=false at build time to hide the demo panel.
 */
const PASSWORD = import.meta.env.VITE_DEMO_PASSWORD || "CampusCrave2026!";

export const DEMO_ENABLED = import.meta.env.VITE_DEMO_ENABLED !== "false";

export const DEMO_ACCOUNTS = [
  {
    id: "customer",
    label: "Customer",
    description: "Browse real restaurants anywhere, order, pay, and track the courier live.",
    email: import.meta.env.VITE_DEMO_CUSTOMER_EMAIL || "demo@campuscrave.app",
    password: PASSWORD,
    landing: "/restaurants",
  },
  {
    id: "admin",
    label: "Restaurant admin",
    description: "See every order and move it from paid to delivered.",
    email: import.meta.env.VITE_DEMO_ADMIN_EMAIL || "admin.demo@campuscrave.app",
    password: PASSWORD,
    landing: "/admin",
  },
];
