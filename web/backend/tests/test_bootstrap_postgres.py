"""Assertions against a newly migrated owned DB, under its restricted runtime."""
from uuid import uuid4
from datetime import timedelta

import pytest
from sqlalchemy import text
from sqlmodel import select

from backend.db.models import SQLModel, OAuthHandoff, User, Vault, utc_now
from backend.db.session import AsyncSessionLocal
from backend.release_migrate import source_head
from backend.security.oauth_handoff import challenge_for, erase_expired, opaque_id, set_attempt_context
from conftest import rls_session

pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend():
    return 'asyncio'


async def test_migrations_include_every_current_model_column():
    async with AsyncSessionLocal() as db:
        columns = (await db.execute(text("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='public'"))).all()
        actual = set(columns)
        missing = [(table.name, column.name) for table in SQLModel.metadata.sorted_tables
                   for column in table.columns if (table.name, column.name) not in actual]
        assert missing == [], f'Model columns absent from fresh migration: {missing}'
        assert (await db.execute(text('SELECT version_num FROM alembic_version'))).scalar_one() == source_head()


async def test_runtime_is_dml_only_and_bootstrap_group_cannot_login():
    async with AsyncSessionLocal() as db:
        role = (await db.execute(text('SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname=current_user'))).one()
        assert tuple(role) == (False, False, False, False)
        assert (await db.execute(text("SELECT rolcanlogin, rolsuper, rolbypassrls FROM pg_roles WHERE rolname='synapse_api'"))).one() == (False, False, False)
        assert (await db.execute(text("SELECT has_schema_privilege(current_user,'public','CREATE'), has_database_privilege(current_user,current_database(),'CREATE')"))).one() == (False, False)
        assert (await db.execute(text("SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','S') AND pg_has_role(current_user,c.relowner,'USAGE')"))).scalar_one() == 0


async def test_fresh_rls_denies_missing_and_foreign_context():
    users = [uuid4(), uuid4()]
    vaults = [uuid4(), uuid4()]
    for user, vault in zip(users, vaults):
        async with rls_session(user) as db:
            db.add(User(id=user, name='Bootstrap QA', email=f'{user}@test.local', google_oauth_id=str(user)))
            await db.flush()
            db.add(Vault(id=vault, user_id=user, name='Synthetic private vault', vault_type='cloud', hlc_timestamp='1792656000000:000000:bootstrap-qa'))
            await db.commit()
    async with AsyncSessionLocal() as db:
        assert (await db.execute(select(Vault))).scalars().all() == []
    for user, vault in zip(users, vaults):
        async with rls_session(user) as db:
            assert [row.id for row in (await db.execute(select(Vault))).scalars().all()] == [vault]


async def test_fresh_oauth_attempt_policies_restrict_expired_only_erasure():
    active,expired=opaque_id(),opaque_id()
    async with AsyncSessionLocal() as db:
        assert (await db.execute(text("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='oauth_handoff'::regclass"))).one()==(True,True)
        policies=(await db.execute(text("SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename='oauth_handoff'"))).scalars().all()
        assert set(policies)=={'oauth_attempt_select','oauth_attempt_insert','oauth_attempt_update','oauth_expired_delete'}
        for attempt,seconds in [(active,300),(expired,-5)]:
            await set_attempt_context(db,attempt)
            db.add(OAuthHandoff(id=attempt,challenge=challenge_for(opaque_id()),nonce=opaque_id(),
                platform='desktop',expires_at=utc_now()+timedelta(seconds=seconds)))
            await db.commit()
    async with AsyncSessionLocal() as db:
        assert (await db.execute(select(OAuthHandoff))).scalars().all()==[]
        assert await erase_expired(db,batch=1)==1
        await set_attempt_context(db,active)
        assert (await db.execute(select(OAuthHandoff))).scalar_one().id==active
        assert (await db.execute(text('DELETE FROM oauth_handoff RETURNING id'))).all()==[]
        await db.rollback()


async def test_fresh_session_activation_column_preserves_ordinary_session_default():
    from backend.db.models import UserSession
    user,session_id=uuid4(),uuid4()
    async with AsyncSessionLocal() as db:
        column=(await db.execute(text("SELECT is_nullable,data_type,character_maximum_length,column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='user_session' AND column_name='activation_attempt_id'"))).one()
        assert tuple(column)==('YES','character varying',43,None)
    async with rls_session(user) as db:
        db.add(User(id=user,name='Activation QA',email=f'{user}@test.local',google_oauth_id=str(user)))
        await db.flush()
        session=UserSession(id=session_id,user_id=user,refresh_token_hash='synthetic-migration-preserved',expires_at=utc_now()+timedelta(days=1))
        db.add(session);await db.commit()
    async with rls_session(user) as db:
        value=(await db.execute(select(UserSession).where(UserSession.id==session_id))).scalar_one()
        assert value.activation_attempt_id is None and not value.is_revoked
        assert value.refresh_token_hash=='synthetic-migration-preserved'
    async with AsyncSessionLocal() as db:
        assert (await db.execute(select(UserSession))).scalars().all()==[]
