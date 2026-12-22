"use client";

import type { DistributorResponse } from "@azara/protocol/api";
import { useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { ProfileForm } from "./profile-form.tsx";
import { Section } from "./section.tsx";

export function ProfileSection({ distributor, onChanged }: { distributor: DistributorResponse; onChanged: () => void }) {
  const [isEditing, setIsEditing] = useState(false);
  const { profile } = distributor;
  return (
    <Section title="Profile">
      {isEditing ? (
        <>
          <ProfileForm distributor={distributor} onSettled={onChanged} />
          <Button onClick={() => { setIsEditing(false); }} variant="quiet">Close</Button>
        </>
      ) : (
        <>
          {profile === null ? (
            <p className="max-w-measure">This distributor has no name yet. People only see its address.</p>
          ) : (
            <div className="grid max-w-measure gap-1 wrap-anywhere">
              <p className="font-medium">{profile.name}</p>
              {profile.description !== "" && <p>{profile.description}</p>}
              {profile.website !== null && <p className="text-muted">{profile.website}</p>}
            </div>
          )}
          <Button onClick={() => { setIsEditing(true); }} variant="secondary">Edit profile</Button>
        </>
      )}
    </Section>
  );
}
