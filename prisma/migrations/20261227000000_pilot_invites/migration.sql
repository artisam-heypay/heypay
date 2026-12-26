-- CreateTable
CREATE TABLE "PilotInvite" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "note" TEXT,
    "invitedById" TEXT,
    "invitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "removedById" TEXT,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "PilotInvite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PilotInvite_email_key" ON "PilotInvite"("email");

-- AddForeignKey
ALTER TABLE "PilotInvite" ADD CONSTRAINT "PilotInvite_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PilotInvite" ADD CONSTRAINT "PilotInvite_removedById_fkey" FOREIGN KEY ("removedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

