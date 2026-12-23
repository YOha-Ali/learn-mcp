import { env } from "cloudflare:workers";
import { getAuth } from "./auth";

// Accepting an invitation, on a signed-in page of this server.
//
// The server sends no email, so it cannot prove by itself that someone owns an
// address. An invitation is accepted only by a signed-in user whose email
// matches AND is marked verified, which today an operator does by hand
// (see TENANCY.md). Anyone can sign up with any address, so without this check
// a stranger could claim another person's invitation.

type Invitation = {
  id: string;
  organizationId: string;
  email: string;
  role: string | null;
  status: string;
  expiresAt: Date | string;
};

export async function acceptInvitation(request: Request): Promise<Response> {
  const answer = (status: number, message: string) => Response.json({ message }, { status });

  // Another website must not be able to accept for a signed-in visitor.
  if (request.headers.get("origin") !== new URL(env.BETTER_AUTH_URL).origin) {
    return answer(403, "This request did not come from this server's page.");
  }
  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) return answer(401, "Sign in first.");

  const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
  if (!body || typeof body.id !== "string" || body.id.length > 100) return answer(400, "Missing invitation.");

  const { adapter } = await getAuth().$context;
  const invitation = await adapter.findOne<Invitation>({
    model: "invitation",
    where: [{ field: "id", value: body.id }],
  });
  // Unknown, used, expired and someone else's all look the same.
  const usable =
    invitation &&
    invitation.status === "pending" &&
    new Date(invitation.expiresAt).getTime() > Date.now() &&
    invitation.email.toLowerCase() === session.user.email.toLowerCase();
  if (!usable) return answer(404, "This invitation is not valid for your account.");
  if (!session.user.emailVerified) {
    return answer(403, "Your email is not verified yet. Ask the company's operator to verify it, then try again.");
  }

  const already = await adapter.findOne({
    model: "member",
    where: [
      { field: "organizationId", value: invitation.organizationId },
      { field: "userId", value: session.user.id },
    ],
  });
  if (!already) {
    await adapter.create({
      model: "member",
      data: {
        organizationId: invitation.organizationId,
        userId: session.user.id,
        role: invitation.role === "admin" ? "admin" : "member",
        createdAt: new Date(),
      },
    });
  }
  await adapter.update({
    model: "invitation",
    where: [{ field: "id", value: invitation.id }],
    update: { status: "accepted" },
  });
  return answer(200, "Done. Connect the app again and choose this company.");
}
