curl -X POST --url '{{baseUrl}}/users?notify=true' -H 'X-Request-Id: {{reqId}}' -H 'Authorization: Bearer {{API_TOKEN}}' -H 'Content-Type: application/json' --data-raw '{
  "name": "{{name}}",
  "note": "quote \" and \\ and é and `tick`"
}'
