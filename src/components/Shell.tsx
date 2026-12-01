"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { pollAdminNotificationsAction, unlockWithPin } from "@/server/actions";
import { LocalStatus } from "./LocalStatus";
import { PinPad } from "./PinPad";

const links = [
  { href: "/home", label: "Home" },
  { href: "/patients", label: "Patients" },
  { href: "/visit/new", label: "Visit" },
  { href: "/pharmacy", label: "Pharmacy" },
  { href: "/more", label: "More" },
];

export function Shell({
  children,
  clinic,
  userName,
  timeoutMinutes,
  notices = [],
  canReceiveAdminNotifications,
  notificationCursor,
}: {
  children: React.ReactNode;
  clinic: string;
  userName: string;
  timeoutMinutes: number;
  notices?: { id: string; title: string; body: string; href: string | null }[];
  canReceiveAdminNotifications: boolean;
  notificationCursor: string;
}) {
  const pathname = usePathname();
  const isPos = pathname === "/pos" || pathname.endsWith("/pos");
  const [locked, setLocked] = useState(false);
  const audioContextRef = useRef<AudioContext | null>(null);

  useEffect(() => {
    const lockNow = () => setLocked(true);
    window.addEventListener("ap-lock", lockNow);
    return () => window.removeEventListener("ap-lock", lockNow);
  }, []);

  useEffect(() => {
    let timer = window.setTimeout(() => setLocked(true), timeoutMinutes * 60 * 1000);
    const reset = () => {
      window.clearTimeout(timer);
      if (!locked) timer = window.setTimeout(() => setLocked(true), timeoutMinutes * 60 * 1000);
    };
    const events = ["pointerdown", "keydown"];
    events.forEach((event) => window.addEventListener(event, reset));
    return () => {
      window.clearTimeout(timer);
      events.forEach((event) => window.removeEventListener(event, reset));
    };
  }, [locked, timeoutMinutes]);

  useEffect(() => {
    if (!canReceiveAdminNotifications) return;
    let active = true;
    let checking = false;
    let cursor = notificationCursor;
    let hasReportedError = false;

    const unlockNotificationAudio = () => {
      try {
        const context = audioContextRef.current ?? new window.AudioContext();
        audioContextRef.current = context;
        if (context.state === "suspended") {
          void context.resume().catch((error: unknown) => {
            console.warn("Could not enable notification sound.", error);
          });
        }
      } catch (error) {
        console.warn("Notification sound is unavailable in this browser.", error);
      }
      document.removeEventListener("pointerdown", unlockNotificationAudio);
      document.removeEventListener("keydown", unlockNotificationAudio);
    };
    document.addEventListener("pointerdown", unlockNotificationAudio);
    document.addEventListener("keydown", unlockNotificationAudio);

    const playNotificationSound = () => {
      const context = audioContextRef.current;
      if (!context || context.state !== "running") return;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const now = context.currentTime;
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(740, now);
      oscillator.frequency.setValueAtTime(880, now + 0.16);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.12, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(now);
      oscillator.stop(now + 0.35);
    };

    const checkForNotifications = async () => {
      if (!active || checking || document.visibilityState === "hidden") return;
      checking = true;
      try {
        const result = await pollAdminNotificationsAction(cursor);
        if (!result.ok) {
          if (!hasReportedError) console.error("Could not check for new admin notifications.", result.error);
          hasReportedError = true;
          return;
        }
        hasReportedError = false;
        cursor = result.serverNow;
        if (result.notifications.length) {
          window.dispatchEvent(new CustomEvent("vetkonnect:admin-notifications", {
            detail: { count: result.notifications.length },
          }));
          playNotificationSound();
        }
      } catch (error) {
        if (!hasReportedError) console.error("Could not check for new admin notifications.", error);
        hasReportedError = true;
      } finally {
        checking = false;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") void checkForNotifications();
    };
    const timer = window.setInterval(() => void checkForNotifications(), 12_000);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    void checkForNotifications();
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      document.removeEventListener("pointerdown", unlockNotificationAudio);
      document.removeEventListener("keydown", unlockNotificationAudio);
      if (audioContextRef.current) {
        void audioContextRef.current.close();
        audioContextRef.current = null;
      }
    };
  }, [canReceiveAdminNotifications, notificationCursor]);

  return (
    <div className={`shell${isPos ? " shell-pos" : ""}`}>
      {!isPos ? <nav className="rail">
        {links.map((link) => (
          <Link key={link.href} href={link.href} className={`${pathname.startsWith(link.href) ? "active" : ""} ${link.href === "/visit/new" ? "visit-link" : ""}`}>
            {link.href === "/visit/new" ? "+" : null}
            {link.label}
          </Link>
        ))}
      </nav> : null}
      <div>
        {!isPos ? <header className="topbar">
          <div className="brand-lockup">
            <img src="/logo.png" alt="" />
            <div>
              <strong>{clinic}</strong>
              <span>{userName}</span>
            </div>
          </div>
          <LocalStatus />
        </header> : null}
        <main className="main">
          {!isPos && notices[0] ? (
            <Link className="notice-bar" href="/pos?panel=notifications">
              <strong>{notices.length > 1 ? `${notices.length} new notices` : notices[0].title}</strong>
              <span>{notices[0].body}</span>
            </Link>
          ) : null}
          {children}
        </main>
      </div>
      {!isPos ? <nav className="bottom-nav">
        {links.map((link) =>
          link.href === "/visit/new" ? (
            <Link key={link.href} href={link.href} className="nav-visit" aria-label="New visit">
              <span className="visit-fab" aria-hidden="true"><b>+</b></span>
              Visit
            </Link>
          ) : (
            <Link key={link.href} href={link.href} className={pathname.startsWith(link.href) ? "active" : ""}>
              {link.label}
            </Link>
          ),
        )}
      </nav> : null}
      {locked ? (
        <div className="lock">
          <div className="login-card">
            <PinPad title="Locked" subtitle={userName} onSubmit={async (pin) => {
              const result = await unlockWithPin(pin);
              if (result.ok) setLocked(false);
              return result;
            }} />
          </div>
        </div>
      ) : null}
    </div>
  );
}
