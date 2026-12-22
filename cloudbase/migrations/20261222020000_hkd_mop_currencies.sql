-- Let settlements be recorded in Hong Kong dollars and Macau patacas.
-- Safe with the previous backend, which never writes the two new codes.
BEGIN;
ALTER TABLE public.payment_records
  DROP CONSTRAINT payment_records_currency_check,
  ADD CONSTRAINT payment_records_currency_check
    CHECK (currency IN ('CNY','JPY','KRW','USD','EUR','HKD','MOP'));
COMMIT;
