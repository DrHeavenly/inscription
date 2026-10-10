import Link from "next/link";
import { unreadCount } from "@/lib/notifications";

/**
 * §2.4's entire presence outside `/notifications` itself: a link, and a number
 * beside it when there is one.
 *
 * The number is set in `--text-faint`, the quietest step on the ramp, and it is
 * the same colour whether it says 1 or 99+. There is no dot, no pulse, no
 * colour that means "unread", and nothing on the favicon — a count that grows
 * more insistent the longer it is ignored is the engagement loop this section
 * exists to refuse. At zero the number is absent rather than a "0", because a
 * zero is still a thing to look at.
 *
 * The ceiling at 99 is not a milestone. It stops four digits reflowing the
 * chrome, and no reader has ever needed the exact size of a backlog.
 */
export async function NotificationCount({
  userId,
  label = "Notifications",
  className,
}: {
  userId: string;
  label?: string;
  className?: string;
}) {
  const unread = await unreadCount(userId);
  return (
    <Link
      href="/notifications"
      className={className}
      aria-label={unread ? `${label}, ${unread} unread` : label}
    >
      {label}
      {unread > 0 && (
        <span className="notification-count" aria-hidden="true">
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </Link>
  );
}
