CREATE TABLE "establishment_creation_requests" (
    "user_id" UUID NOT NULL,
    "key" VARCHAR(200) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "response" JSONB,

    CONSTRAINT "establishment_creation_requests_pkey" PRIMARY KEY ("user_id", "key"),
    CONSTRAINT "establishment_creation_requests_user_id_fkey"
        FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
