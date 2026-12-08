-- Apply to a separate synthetic evaluation database as its migration identity.
-- No budget row or runtime privilege is granted by this script.
CREATE SCHEMA synix_evaluation;
REVOKE ALL ON SCHEMA synix_evaluation FROM PUBLIC;

CREATE TABLE synix_evaluation.budget (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    authorization_id uuid NOT NULL UNIQUE,
    enabled boolean NOT NULL DEFAULT false,
    expires_at timestamptz NOT NULL,
    model text NOT NULL CHECK (model = 'gpt-5.4-mini-2026-03-17'),
    attempt_limit integer NOT NULL CHECK (attempt_limit BETWEEN 1 AND 60),
    ceiling_nano_usd bigint NOT NULL CHECK (ceiling_nano_usd BETWEEN 1 AND 1500000000)
);

CREATE TABLE synix_evaluation.attempt (
    operation_id uuid PRIMARY KEY,
    authorization_id uuid NOT NULL REFERENCES synix_evaluation.budget(authorization_id),
    started_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    output_limit integer NOT NULL CHECK (output_limit BETWEEN 1 AND 1200),
    reserved_nano_usd bigint GENERATED ALWAYS AS (18000000::bigint + output_limit::bigint * 4500) STORED,
    state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved', 'dispatching', 'metered', 'uncertain', 'breach')),
    quoted_input_tokens integer CHECK (quoted_input_tokens BETWEEN 1 AND 12000),
    input_tokens integer CHECK (input_tokens >= 0),
    output_tokens integer CHECK (output_tokens >= 0),
    failure_reason text CHECK (failure_reason IN ('refused', 'timeout', 'rate_limited', 'unavailable', 'invalid_response')),
    elapsed_ms integer CHECK (elapsed_ms >= 0),
    settled_nano_usd bigint GENERATED ALWAYS AS (input_tokens::bigint * 750 + output_tokens::bigint * 4500) STORED,
    accounted_nano_usd bigint GENERATED ALWAYS AS (
        coalesce(9000000::bigint + input_tokens::bigint * 750 + output_tokens::bigint * 4500,
                 18000000::bigint + output_limit::bigint * 4500)
    ) STORED,
    CHECK ((state IN ('metered', 'breach')) = (input_tokens IS NOT NULL)),
    CHECK ((input_tokens IS NULL) = (output_tokens IS NULL)),
    CHECK ((input_tokens IS NULL) = (elapsed_ms IS NULL)),
    CHECK ((state = 'reserved' AND quoted_input_tokens IS NULL) OR state = 'uncertain'
           OR (state IN ('dispatching', 'metered', 'breach') AND quoted_input_tokens IS NOT NULL)),
    CHECK (state <> 'metered' OR (input_tokens = quoted_input_tokens AND output_tokens <= output_limit)),
    CHECK (state <> 'breach' OR (input_tokens <> quoted_input_tokens OR output_tokens > output_limit))
);

REVOKE ALL ON ALL TABLES IN SCHEMA synix_evaluation FROM PUBLIC;
