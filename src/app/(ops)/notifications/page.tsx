import { redirect } from "next/navigation";

export default async function NotificationsPage() {
  redirect("/pos?panel=notifications");
}
