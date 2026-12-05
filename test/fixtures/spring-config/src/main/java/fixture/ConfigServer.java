package fixture;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.web.servlet.context.ServletWebServerApplicationContext;
import org.springframework.cloud.config.server.EnableConfigServer;

@SpringBootApplication(scanBasePackages = "fixture.server")
@EnableConfigServer
public class ConfigServer {
    public static void main(String[] args) {
        var context = (ServletWebServerApplicationContext) SpringApplication.run(ConfigServer.class, args);
        System.out.println("FIXTURE_PORT=" + context.getWebServer().getPort());
    }
}
