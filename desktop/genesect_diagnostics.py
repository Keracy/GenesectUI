"""Local diagnostics. Keep request bodies, response text and session tokens out of logs."""

import logging
from logging.handlers import RotatingFileHandler
from pathlib import Path
import secrets
import traceback

logger = logging.getLogger("genesect")
logger.addHandler(logging.NullHandler())


def configure(directory: Path) -> None:
    try:
        log = RotatingFileHandler(
            directory / "diagnostics.log", maxBytes=2_000_000, backupCount=3, encoding="utf-8", delay=True
        )
        log.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
        logger.addHandler(log)
    except OSError:
        pass


def report(operation: str, exc: BaseException, job: str = "") -> str:
    incident = secrets.token_hex(4)
    frames = traceback.extract_tb(exc.__traceback__)
    trace = "\n".join(f"{Path(f.filename).name}:{f.lineno} in {f.name}" for f in frames)
    logger.error("%s %s job=%s %s\n%s", incident, operation, job or "-", type(exc).__name__, trace)
    return incident


def response(exc: Exception, route: str) -> tuple[int, dict[str, str]]:
    if isinstance(exc, (ValueError, KeyError)):
        return 400, {"message": str(exc)}
    incident = report(route, exc)
    if isinstance(exc, OSError):
        return 503, {"message": f"Ресурс недоступен. Проверьте подключение и доступ к файлам. Код {incident}"}
    return 500, {"message": f"Внутренняя ошибка. Код {incident}. Подробности в logs/diagnostics.log."}
