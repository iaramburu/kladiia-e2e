# The database of the throwaway environment, with a clock that the tests can move: libfaketime reads the seconds it is ahead from /clock/faketime at every call, so
# now() and the triggers that compare with it see the same time as the backend (src/data/clock.ts). Never used anywhere else.
FROM postgres:19-alpine
RUN apk add --no-cache libfaketime
ENV LD_PRELOAD=/usr/lib/faketime/libfaketime.so.1 FAKETIME_TIMESTAMP_FILE=/clock/faketime FAKETIME_NO_CACHE=1 FAKETIME_DONT_FAKE_MONOTONIC=1 FAKETIME_DISABLE_SHM=1
