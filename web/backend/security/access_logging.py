"""Protect pinned Uvicorn access and error records before handler fanout.

Access records lose query payloads; server error/exception records become a fixed
marker. This does not sanitize reverse proxies or arbitrary application logging.
"""
import logging

_MESSAGE = '%s - "%s %s HTTP/%s" %d'
_METHODS = {'GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT'}


class QuerylessAccessFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        # A changed/foreign record shape must not fall through and disclose its
        # original message. Qualify new server versions before changing this.
        if not isinstance(record.args, tuple) or len(record.args) != 5:
            return False
        client, method, path, version, status = record.args
        if (not isinstance(path, str) or not path.startswith('/') or not path.isprintable()
                or not isinstance(client, str) or not client.isprintable() or len(client) > 256
                or not isinstance(method, str) or not isinstance(version, str)
                or version not in {'1.0', '1.1', '2', '2.0', '3', '3.0'}
                or not isinstance(status, int) or isinstance(status, bool) or not 100 <= status <= 599):
            return False
        path = path.split('?', 1)[0].split('#', 1)[0]
        if len(path) > 4096:
            return False
        record.msg = _MESSAGE
        record.args = (client, method if method in _METHODS else 'OTHER', path, version, status)
        record.exc_info = record.exc_text = record.stack_info = None
        record.__dict__.pop('color_message', None)
        return True


_FILTER = QuerylessAccessFilter()


class ContentFreeServerErrorFilter(logging.Filter):
    """Keep server failures observable without formatting exception payloads.

    Uvicorn reraises/logs ASGI failures after an application's sanitized response.
    This is a separate boundary from the access logger and application handler.
    Lower-severity non-exception server status messages retain their old behavior.
    """
    def filter(self, record: logging.LogRecord) -> bool:
        if record.levelno >= logging.ERROR or record.exc_info or record.stack_info:
            record.msg = 'SERVER_RUNTIME_ERROR'
            record.args = ()
            record.exc_info = record.exc_text = record.stack_info = None
            record.__dict__.pop('color_message', None)
            record.__dict__.pop('message', None)
        return True


_SERVER_ERROR_FILTER = ContentFreeServerErrorFilter()


def install_access_log_filter() -> None:
    # Logger.addFilter is idempotent for this singleton. Install on the logger,
    # before formatting/fanout, rather than just one of its handlers.
    logging.getLogger('uvicorn.access').addFilter(_FILTER)
    logging.getLogger('uvicorn.error').addFilter(_SERVER_ERROR_FILTER)
