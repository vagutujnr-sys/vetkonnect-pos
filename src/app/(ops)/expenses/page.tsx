import { redirect } from "next/navigation";

export default function ExpensesPage() {
  redirect("/pos?panel=expenses");
}
