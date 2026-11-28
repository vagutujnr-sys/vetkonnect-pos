"use client";

import { loginWithPin } from "@/server/actions";
import { PinPad } from "./PinPad";

export function ClientsOnboardingLogin({
  practiceCode,
  organizationName,
  logoUrl,
}: {
  practiceCode: string;
  organizationName: string;
  logoUrl: string | null;
}) {
  return (
    <main className="client-onboarding-page">
      <section className="client-onboarding-card client-onboarding-login">
        <img className="client-onboarding-logo" src={logoUrl || "/vetkonnect-logo.png"} alt="" />
        <p className="client-onboarding-eyebrow">CLIENT REGISTRATION</p>
        <h1>{organizationName}</h1>
        <p className="client-onboarding-intro">Sign in with any active practice user PIN to begin.</p>
        <PinPad
          title="Enter your practice PIN"
          onSubmit={(pin) => loginWithPin(pin, practiceCode, "clients-onboarding")}
        />
      </section>
    </main>
  );
}
