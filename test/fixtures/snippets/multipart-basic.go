// Replace {{variables}} with real values (Plainwire does not resolve them into snippets, so secrets stay out).
package main

import (
	"bytes"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"os"
	"time"
)

func main() {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	if err := mw.WriteField("title", "Profile {{who}}"); err != nil {
		panic(err)
	}
	{
		data, err := os.ReadFile("fixtures/avatar.png")
		if err != nil {
			panic(err)
		}
		h := textproto.MIMEHeader{}
		h.Set("Content-Disposition", "form-data; name=\"avatar\"; filename=\"avatar.png\"")
		h.Set("Content-Type", "application/octet-stream")
		part, err := mw.CreatePart(h)
		if err != nil {
			panic(err)
		}
		if _, err := part.Write(data); err != nil {
			panic(err)
		}
	}
	{
		data, err := os.ReadFile("docs/a \"b\".pdf")
		if err != nil {
			panic(err)
		}
		h := textproto.MIMEHeader{}
		h.Set("Content-Disposition", "form-data; name=\"doc\"; filename=\"report.pdf\"")
		h.Set("Content-Type", "application/pdf")
		part, err := mw.CreatePart(h)
		if err != nil {
			panic(err)
		}
		if _, err := part.Write(data); err != nil {
			panic(err)
		}
	}
	if err := mw.Close(); err != nil {
		panic(err)
	}
	req, err := http.NewRequest("POST", "https://api.example.test/avatars", &buf)
	if err != nil {
		panic(err)
	}
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.SetBasicAuth("{{user}}", "{{PASSWORD}}")
	client := &http.Client{}
	client.Timeout = 2500 * time.Millisecond
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	res, err := client.Do(req)
	if err != nil {
		panic(err)
	}
	defer res.Body.Close()
	out, err := io.ReadAll(res.Body)
	if err != nil {
		panic(err)
	}
	fmt.Println(res.StatusCode, string(out))
}
