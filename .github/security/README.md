# Control de secretos

CI usa Gitleaks 8.30.1 con el paquete verificado por SHA-256. Revisa el árbol de la integración en un checkout limpio y, para cada PR, los commits que agrega. Una ejecución manual revisa el árbol del ref seleccionado. La salida de CI contiene sólo regla, número de línea y recuentos.

Para revisar lo preparado, instalá esa versión en el PATH y ejecutá desde la raíz del repositorio.

```sh
python .github/security/scan.py --staged
```

El hook es optativo. Si ya hay un pre-commit, integrá esta llamada antes de su salida exitosa conservando las validaciones existentes. Nunca reemplaces el hook compartido ni cambies la configuración global de Git.

```sh
sh .github/security/pre-commit || exit 1
```

Las excepciones de reviewed.txt dependen de la ruta exacta, la regla y el SHA-256 de la línea completa sin su terminador. Se revisaron los ejemplos, las pruebas y los identificadores públicos anon de Supabase. No se exceptúan directorios. Una variación de la línea exige otra revisión. No agregues credenciales ni sus huellas a la lista. Los comentarios de exclusión en línea se ignoran.

Si aparece un secreto, detené la publicación y retiralo de todos los commits nuevos. Cuando hubo exposición, pedí su revocación al responsable y conservá sólo evidencia redactada. El chequeo automático no acredita la ausencia de secretos.
