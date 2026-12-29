# The machine every case runs on: Playwright's browsers, Postgres, the shop's packages and
# a stand-in for the carrier. A case's own copy of the shop is copied in when it runs.
# Build context: the repo's root. The Playwright version matches apps/shop/package.json
# and src/trace/trace.ts (a test checks it).
FROM mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579

RUN apt-get update \
	&& apt-get install -y --no-install-recommends postgresql-16 \
	&& rm -rf /var/lib/apt/lists/*

# Trust on the loopback address: the database holds only the sample catalog, and the
# container has no network.
RUN sed -i 's/scram-sha-256/trust/' /etc/postgresql/16/main/pg_hba.conf \
	&& service postgresql start \
	&& su postgres -c "createuser shop && createdb -O shop shop" \
	&& service postgresql stop

WORKDIR /work/shop
COPY apps/shop/package.json apps/shop/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY evals/image/carrier.ts evals/image/run.sh /opt/runner/
CMD ["bash", "/opt/runner/run.sh"]
