-- Provision only in the isolated PostgreSQL test database.
CREATE SCHEMA stage0_fixture;
CREATE TABLE stage0_fixture."Target" (
    "Id" integer NOT NULL,
    "Label" text,
    "Amount" integer NOT NULL
);
CREATE TABLE stage0_fixture."TargetConstraints" (
    "Id" integer PRIMARY KEY,
    "Label" text NOT NULL,
    "Amount" integer NOT NULL
);
