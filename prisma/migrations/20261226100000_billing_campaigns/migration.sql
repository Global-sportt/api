CREATE TABLE billing_campaigns (
 id UUID PRIMARY KEY, code VARCHAR(32) NOT NULL UNIQUE, plan_id TEXT NOT NULL CHECK(plan_id IN ('basic','premium')),
 percent INTEGER NOT NULL CHECK(percent BETWEEN 1 AND 99), max_uses INTEGER NOT NULL CHECK(max_uses>0),
 minimum_paid INTEGER NOT NULL CHECK(minimum_paid>=0), recovered_only BOOLEAN NOT NULL,
 starts_at TIMESTAMPTZ(6) NOT NULL, ends_at TIMESTAMPTZ(6) NOT NULL CHECK(ends_at>starts_at),
 created_by UUID NOT NULL, created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE billing_redemptions (
 id UUID PRIMARY KEY, subscription_id UUID NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE ON UPDATE CASCADE,
 campaign_id UUID NOT NULL REFERENCES billing_campaigns(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 due_at TIMESTAMPTZ(6) NOT NULL, created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 plan_id TEXT NOT NULL, base_minor BIGINT NOT NULL, amount_minor BIGINT NOT NULL CHECK(amount_minor>0 AND amount_minor<base_minor),
 UNIQUE(subscription_id,due_at), UNIQUE(campaign_id,subscription_id)
);
