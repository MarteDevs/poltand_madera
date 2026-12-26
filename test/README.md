# Pruebas

`npm test` arranca el servidor como proceso hijo y **borra y recrea tablas** en la base indicada.
Usa solo una base desechable; se niega a correr si el host no es `127.0.0.1` o el nombre no termina en `_test`.

```sh
docker run -d --name madera-test -p 127.0.0.1:3399:3306 --tmpfs /var/lib/mysql \
  -e MYSQL_ROOT_PASSWORD=clave-local-de-pruebas -e MYSQL_DATABASE=madera_test mysql:8.4
TEST_DB_HOST=127.0.0.1 TEST_DB_PORT=3399 TEST_DB_USER=root \
  TEST_DB_PASSWORD=clave-local-de-pruebas TEST_DB_NAME=madera_test npm test
docker rm -f madera-test
```
