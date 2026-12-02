import type { Metadata } from "next";
import MonitoringDashboard from "@/components/monitoring/MonitoringDashboard";

export const metadata: Metadata = {
  title: "Urban change monitoring — Rajasthan Imagery Explorer",
  description: "Automatic satellite watch areas, change candidates and field-verification digests.",
};

export default function MonitoringPage() {
  return <MonitoringDashboard />;
}
