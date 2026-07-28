"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toggleFollow } from "@/app/actions";
import { PublishModal, type SeriesOption } from "./publish-modal";

export function FollowButton({
  followeeId,
  following,
  path,
  signedIn,
}: {
  followeeId: string;
  following: boolean;
  path: string;
  signedIn: boolean;
}) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <button
      className={`ghost${following ? " on" : ""}`}
      disabled={pending}
      onClick={() => {
        if (!signedIn) return router.push("/login");
        start(() => toggleFollow(followeeId, path));
      }}
    >
      {following ? "Following" : "Follow"}
    </button>
  );
}

export function PublishButton({ series }: { series: SeriesOption[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="ghost" onClick={() => setOpen(true)}>
        Publish a piece…
      </button>
      <PublishModal open={open} onClose={() => setOpen(false)} series={series} />
    </>
  );
}
