"""D019: automatic remote diagnostics are off, including ambient DSN config.

Deliberate sanitized sharing needs a separate preview/processor contract.
No secret-bearing request, traceback locals or transaction is exported here.
"""
import sentry_sdk
from sentry_sdk.client import NonRecordingClient


def disable_automatic_reporting() -> None:
    # Do not construct Client/init at all: SDK clients can inherit DSN/Spotlight
    # configuration, and even an empty-DSN Client reports itself active. Explicit
    # non-recording scopes prevent body, locals, transactions and sessions from
    # being collected. Called before serving requests; it is not a dynamic switch.
    for scope in (sentry_sdk.get_global_scope(), sentry_sdk.get_isolation_scope(),
                  sentry_sdk.get_current_scope()):
        scope.set_client(NonRecordingClient())
