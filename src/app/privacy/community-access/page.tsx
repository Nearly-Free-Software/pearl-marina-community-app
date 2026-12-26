import Link from "next/link";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { COMMUNITY_ACCESS_PRIVACY_VERSION, COMMUNITY_REMOVAL_RETENTION_DAYS } from "@/lib/community-access";

export const metadata = { title: "WhatsApp community privacy notice · Pearl Marina" };

export default function CommunityAccessPrivacyPage() {
  return (
    <main className="min-h-screen px-5 py-10">
      <Card className="mx-auto max-w-2xl">
        <CardHeader><CardTitle>WhatsApp community privacy notice</CardTitle><CardDescription>Version {COMMUNITY_ACCESS_PRIVACY_VERSION}</CardDescription></CardHeader>
        <CardContent className="space-y-5 text-sm leading-7 text-muted-foreground">
          <p>The Pearl Marina WhatsApp community is for people connected to the estate. To keep it that way, each member is listed by a Pearl Marina homeowner, or by the community’s volunteer administrators.</p>
          <p><span className="font-medium text-foreground">What we keep.</span> Your name, your WhatsApp number, which part of the estate you are connected to, which homeowner listed you, and whether that homeowner says you are an owner, family, a tenant or staff. If the volunteer administrators listed you instead, we keep a short note of your role in the estate. We keep no ID and nothing more about your relationship to the homeowner.</p>
          <p><span className="font-medium text-foreground">Who can see it.</span> The homeowner who listed you, and the volunteer administrators who add and remove people on WhatsApp. It is not shown to other residents and is never sold or shared outside the community’s administration.</p>
          <p><span className="font-medium text-foreground">How it is used.</span> Only to add you to the WhatsApp community and the groups that are meant for you (some are for owners only), and to remove you when you no longer need access.</p>
          <p><span className="font-medium text-foreground">How long we keep it.</span> For as long as you are listed. When you are removed, your name, your number and how you are connected to the home are erased {COMMUNITY_REMOVAL_RETENTION_DAYS} days later. A record that an addition and removal took place may remain, without your details.</p>
          <p><span className="font-medium text-foreground">Your choices.</span> You can ask the homeowner who listed you to remove you at any time, or leave the WhatsApp community yourself. You can also ask a community administrator on WhatsApp to show you, correct, or erase your details; you do not need the homeowner’s agreement. This list is kept by the Pearl Marina community’s volunteer administrators on behalf of the homeowners’ association.</p>
          <Link href="/dashboard" className="inline-block font-medium text-primary underline">Go to the Pearl Marina app</Link>
        </CardContent>
      </Card>
    </main>
  );
}
